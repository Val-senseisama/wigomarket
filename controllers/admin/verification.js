const asyncHandler = require("express-async-handler");
const User = require("../../models/userModel");
const Store = require("../../models/storeModel");
const DispatchProfile = require("../../models/dispatchProfileModel");
const Wallet = require("../../models/walletModel");
const Transaction = require("../../models/transactionModel");
const payments = require("../../services/payments");
const audit = require("../../services/auditService");
const { WITHDRAWAL } = require("../../services/withdrawalPayoutService");
const validateMongodbId = require("../../utils/validateMongodbId");
const { containsFilter } = require("../../utils/searchRegex");
const { matchingUserIds } = require("./userSearch");
const { bankAccountView } = require("./finance");

/** A provider name lookup older than this must be redone before verifying. */
const RESOLUTION_TTL_MS = 30 * 60 * 1000;

// Riders who have uploaded everything (setupLevel 3) — the review queue.
const RIDER_READY = {
  "documents.driverLicense.image": { $nin: [null, ""] },
  "documents.vehicleRegistration.image": { $nin: [null, ""] },
  "documents.nin.image": { $nin: [null, ""] },
  "paymentInfo.accountNumber": { $nin: [null, ""] },
};

// ── Name matching ─────────────────────────────────────────────────────────────

const tokens = (name) =>
  String(name || "")
    .toUpperCase()
    .replace(/[^A-Z\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);

/**
 * How well two account names agree, ignoring order, case and punctuation
 * (banks return "OKAFOR CHIDI EMEKA" for "Chidi Okafor").
 * @returns {"match"|"partial"|"mismatch"|"unknown"}
 */
const compareNames = (a, b) => {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return "unknown";
  const [small, large] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  const shared = [...small].filter((t) => large.has(t)).length;
  if (shared === small.size) return "match";
  return shared > 0 ? "partial" : "mismatch";
};

const ownerName = (u) => u?.fullName || [u?.firstname, u?.lastname].filter(Boolean).join(" ") || null;

// ── Queue summary ─────────────────────────────────────────────────────────────

const getVerificationSummary = asyncHandler(async (req, res) => {
  const [
    usersPending,
    storesPending,
    ridersReady,
    ridersIncomplete,
    ridersUnverifiedDocs,
    bankAccounts,
    awaitingWithdrawals,
  ] = await Promise.all([
    User.countDocuments({ status: "pending" }),
    Store.countDocuments({ status: "pending" }),
    DispatchProfile.countDocuments({ status: "pending", ...RIDER_READY }),
    DispatchProfile.countDocuments({ status: "pending", $nor: [RIDER_READY] }),
    DispatchProfile.countDocuments({
      status: { $in: ["pending", "approved"] },
      $or: ["driverLicense", "vehicleRegistration", "nin"].map((d) => ({
        [`documents.${d}.image`]: { $nin: [null, ""] },
        [`documents.${d}.verified`]: { $ne: true },
      })),
    }),
    Wallet.aggregate([
      { $unwind: "$bankAccounts" },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          unverified: { $sum: { $cond: ["$bankAccounts.isVerified", 0, 1] } },
        },
      },
    ]),
    Transaction.find(
      { ...WITHDRAWAL, status: "pending", "payout.status": { $ne: "in_transit" } },
      "entries",
    ).lean(),
  ]);

  // Withdrawals waiting on a decision whose payout account isn't verified yet.
  const ownerIds = awaitingWithdrawals
    .map((t) => t.entries.find((e) => e.account === "wallet_vendor")?.userId)
    .filter(Boolean);
  const wallets = await Wallet.find({ user: { $in: ownerIds } }, "user bankAccounts").lean();
  const unverifiedDestination = new Set(
    wallets
      .filter((w) => {
        const bank = w.bankAccounts?.find((a) => a.isDefault) || w.bankAccounts?.[0];
        return !bank?.isVerified;
      })
      .map((w) => String(w.user)),
  );
  const withdrawalsToUnverifiedAccounts = ownerIds.filter((id) => unverifiedDestination.has(String(id))).length;

  res.json({
    success: true,
    data: {
      users: { pending: usersPending },
      stores: { pending: storesPending },
      riders: { ready: ridersReady, incomplete: ridersIncomplete, unverifiedDocuments: ridersUnverifiedDocs },
      bankAccounts: {
        total: bankAccounts[0]?.total ?? 0,
        unverified: bankAccounts[0]?.unverified ?? 0,
        withdrawalsAwaitingToUnverified: withdrawalsToUnverifiedAccounts,
      },
    },
  });
});

// ── Bank accounts ─────────────────────────────────────────────────────────────

const listBankAccounts = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const skip = (page - 1) * limit;

  const match = {};
  if (req.query.verified === "true") match["bankAccounts.isVerified"] = true;
  else if (req.query.verified === "false") match["bankAccounts.isVerified"] = { $ne: true };
  else if (req.query.verified !== undefined && req.query.verified !== "") {
    return res.status(400).json({ success: false, message: "verified must be true or false" });
  }

  const userIds = await matchingUserIds(req.query.search);
  const accountRx = containsFilter(req.query.search);
  const searchMatch = userIds
    ? { $or: [{ user: { $in: userIds } }, { "bankAccounts.accountNumber": accountRx }, { "bankAccounts.accountName": accountRx }] }
    : {};

  const [result] = await Wallet.aggregate([
    { $unwind: "$bankAccounts" },
    { $match: { ...match, ...searchMatch } },
    {
      $facet: {
        rows: [
          // Unverified accounts on wallets with money first: they can be withdrawn to.
          { $sort: { "bankAccounts.isVerified": 1, balance: -1, _id: 1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $lookup: {
              from: "users",
              localField: "user",
              foreignField: "_id",
              as: "owner",
              pipeline: [{ $project: { fullName: 1, firstname: 1, lastname: 1, email: 1, mobile: 1, role: 1 } }],
            },
          },
          { $project: { user: 1, balance: 1, currency: 1, status: 1, bankAccounts: 1, owner: { $first: "$owner" } } },
        ],
        total: [{ $count: "n" }],
      },
    },
  ]);

  const total = result.total[0]?.n ?? 0;
  res.json({
    success: true,
    data: {
      accounts: result.rows.map((r) => ({
        walletId: r._id,
        walletStatus: r.status,
        balance: r.balance,
        currency: r.currency,
        owner: r.owner ?? null,
        account: bankAccountView(r.bankAccounts),
        nameCheck: compareNames(r.bankAccounts.accountName, ownerName(r.owner)),
      })),
      pagination: { total, page, pages: Math.ceil(total / limit), hasMore: skip + result.rows.length < total },
    },
  });
});

const loadAccount = async (walletId, accountId) => {
  validateMongodbId(walletId);
  validateMongodbId(accountId);
  const wallet = await Wallet.findById(walletId).populate("user", "fullName firstname lastname email");
  const account = wallet?.bankAccounts?.id(accountId) ?? null;
  return { wallet, account };
};

/**
 * Look the account up with the payment provider and record what the bank says
 * the holder is called. Read-only toward money; the provider call happens
 * outside any database transaction.
 */
const resolveBankAccount = asyncHandler(async (req, res) => {
  const { wallet, account } = await loadAccount(req.params.id, req.params.accountId);
  if (!account) return res.status(404).json({ success: false, message: "Bank account not found" });
  if (!account.bankCode) {
    return res.status(400).json({
      success: false,
      message: "This account has no bank code, so it can't be checked with the provider. Ask the owner to re-add it.",
    });
  }

  const provider = payments.getProvider();
  let resolved;
  try {
    resolved = await provider.resolveAccount({ accountNumber: account.accountNumber, bankCode: account.bankCode });
  } catch (err) {
    return res.status(502).json({ success: false, message: `${provider.name ?? "Provider"} lookup failed: ${err.message}` });
  }
  const resolvedName = resolved?.accountName?.trim() || null;
  if (!resolvedName) {
    return res.status(502).json({ success: false, message: "The provider returned no account name" });
  }

  const now = new Date();
  // Positional update (balance is $inc-managed, so never re-save the wallet).
  // Only record the lookup if the account still has the number and bank code
  // we asked about, and remember which ones they were: an edit racing the
  // provider call must not inherit this name.
  const recorded = await Wallet.updateOne(
    {
      _id: wallet._id,
      bankAccounts: { $elemMatch: { _id: account._id, accountNumber: account.accountNumber, bankCode: account.bankCode } },
    },
    {
      $set: {
        "bankAccounts.$.lastResolvedName": resolvedName,
        "bankAccounts.$.lastResolvedAt": now,
        "bankAccounts.$.lastResolvedAccountNumber": account.accountNumber,
        "bankAccounts.$.lastResolvedBankCode": account.bankCode,
      },
    },
  );
  if (!recorded.matchedCount) {
    return res.status(409).json({ success: false, message: "The account changed during the lookup; check it again" });
  }

  audit.log({
    action: "admin.bank_account_resolved",
    actor: audit.actor(req),
    resource: { type: "wallet", id: wallet._id },
    metadata: { accountId: String(account._id), accountNumber: `****${account.accountNumber.slice(-4)}`, resolvedName },
  });

  res.json({
    success: true,
    data: {
      resolvedName,
      storedName: account.accountName,
      ownerName: ownerName(wallet.user),
      matchesStoredName: compareNames(resolvedName, account.accountName),
      matchesOwner: compareNames(resolvedName, ownerName(wallet.user)),
      resolvedAt: now,
    },
  });
});

const setBankAccountVerification = asyncHandler(async (req, res) => {
  const { verified, note } = req.body || {};
  if (typeof verified !== "boolean") {
    return res.status(400).json({ success: false, message: "verified must be true or false" });
  }
  const { wallet, account } = await loadAccount(req.params.id, req.params.accountId);
  if (!account) return res.status(404).json({ success: false, message: "Bank account not found" });

  if (verified) {
    const fresh = account.lastResolvedAt && Date.now() - new Date(account.lastResolvedAt).getTime() < RESOLUTION_TTL_MS;
    // The lookup must be for exactly these details, not ones edited since.
    const sameDetails =
      account.lastResolvedAccountNumber === account.accountNumber && account.lastResolvedBankCode === account.bankCode;
    if (!account.lastResolvedName || !fresh || !sameDetails) {
      return res.status(409).json({
        success: false,
        message: "Check the account with the bank first (POST …/resolve); lookups older than 30 minutes, or for earlier account details, don't count",
      });
    }
  }

  const before = { isVerified: !!account.isVerified };
  const set = verified
    ? {
        "bankAccounts.$.isVerified": true,
        "bankAccounts.$.verifiedAt": new Date(),
        "bankAccounts.$.verifiedBy": req.user._id,
        "bankAccounts.$.verifiedName": account.lastResolvedName,
      }
    : { "bankAccounts.$.isVerified": false };
  const unset = verified
    ? {}
    : { "bankAccounts.$.verifiedAt": "", "bankAccounts.$.verifiedBy": "", "bankAccounts.$.verifiedName": "" };

  // Guard on the details and the lookup we checked, so an edit (or a new
  // lookup) racing the click can't be verified.
  const result = await Wallet.updateOne(
    {
      _id: wallet._id,
      bankAccounts: {
        $elemMatch: {
          _id: account._id,
          accountNumber: account.accountNumber,
          bankCode: account.bankCode,
          ...(verified ? { lastResolvedAt: account.lastResolvedAt, lastResolvedName: account.lastResolvedName } : {}),
        },
      },
    },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
  );
  if (!result.matchedCount) {
    return res.status(409).json({ success: false, message: "The account changed while you were reviewing it; check it again" });
  }

  audit.log({
    action: verified ? "admin.bank_account_verified" : "admin.bank_account_unverified",
    actor: audit.actor(req),
    resource: { type: "wallet", id: wallet._id, displayName: wallet.user?.email },
    changes: { before, after: { isVerified: verified } },
    metadata: {
      accountId: String(account._id),
      accountNumber: `****${account.accountNumber.slice(-4)}`,
      verifiedName: verified ? account.lastResolvedName : undefined,
      note: typeof note === "string" && note.trim() ? note.trim() : undefined,
    },
  });

  const updated = await Wallet.findById(wallet._id, "bankAccounts").lean();
  const view = bankAccountView(updated.bankAccounts.find((a) => String(a._id) === String(account._id)));
  res.json({ success: true, message: verified ? "Bank account verified" : "Verification removed", data: view });
});

module.exports = {
  getVerificationSummary,
  listBankAccounts,
  resolveBankAccount,
  setBankAccountVerification,
  compareNames,
};
