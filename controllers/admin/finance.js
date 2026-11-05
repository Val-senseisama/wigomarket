const asyncHandler = require("express-async-handler");
const Wallet = require("../../models/walletModel");
const WalletDrift = require("../../models/walletDriftModel");
const Transaction = require("../../models/transactionModel");
const BillPayment = require("../../models/billPaymentModel");
const audit = require("../../services/auditService");
const money = require("../../utils/money");
const validateMongodbId = require("../../utils/validateMongodbId");
const payoutService = require("../../services/withdrawalPayoutService");
const reversalService = require("../../services/transactionReversalService");
const adjustmentService = require("../../services/walletAdjustmentService");
const { matchingUserIds } = require("./userSearch");

const USER_FIELDS = "fullName firstname lastname email mobile role status";

const paging = (query, defaultLimit = 20) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
};

const paginated = (total, page, limit, count, skip) => ({
  total,
  page,
  pages: Math.ceil(total / limit),
  hasMore: skip + count < total,
});

/** Map a service error carrying statusCode to its response; rethrow anything else. */
const respondWith = (res, err, ...types) => {
  if (types.some((T) => err instanceof T)) {
    return res.status(err.statusCode).json({ success: false, message: err.message });
  }
  throw err;
};

// ── Reversal ──────────────────────────────────────────────────────────────────

const reverseTransaction = asyncHandler(async (req, res) => {
  try {
    const result = await reversalService.reverseTransaction({
      transactionId: req.params.transactionId,
      reason: req.body?.reason,
      actor: audit.actor(req),
    });
    res.json({ success: true, message: "Transaction reversed", data: result });
  } catch (err) {
    respondWith(res, err, reversalService.ReversalError);
  }
});

// ── Wallets ───────────────────────────────────────────────────────────────────

/** A bank account as admins see it; the wallet PIN never leaves the model. */
const bankAccountView = (a) => ({
  _id: a._id,
  accountName: a.accountName,
  accountNumber: a.accountNumber,
  bankName: a.bankName,
  bankCode: a.bankCode ?? null,
  phoneNumber: a.phoneNumber,
  isDefault: !!a.isDefault,
  isVerified: !!a.isVerified,
  verifiedAt: a.verifiedAt ?? null,
  verifiedBy: a.verifiedBy ?? null,
  verifiedName: a.verifiedName ?? null,
  lastResolvedName: a.lastResolvedName ?? null,
  lastResolvedAt: a.lastResolvedAt ?? null,
});

const getWallet = asyncHandler(async (req, res) => {
  validateMongodbId(req.params.id);
  const wallet = await Wallet.findById(req.params.id)
    .populate("user", USER_FIELDS)
    .populate("bankAccounts.verifiedBy", "fullName firstname lastname email")
    .lean();
  if (!wallet) return res.status(404).json({ success: false, message: "Wallet not found" });

  const userId = wallet.user?._id ?? wallet.user;
  const [ledgerBalance, drift, pendingWithdrawals] = await Promise.all([
    audit.ledgerBalance(userId),
    WalletDrift.findOne({ wallet: wallet._id, status: { $in: ["open", "investigating"] } }).lean(),
    Transaction.countDocuments({
      ...payoutService.WITHDRAWAL,
      status: "pending",
      entries: { $elemMatch: { account: "wallet_vendor", userId } },
    }),
  ]);

  const { withdrawalPin, ...rest } = wallet; // eslint-disable-line no-unused-vars
  res.json({
    success: true,
    data: {
      wallet: { ...rest, bankAccounts: (wallet.bankAccounts || []).map(bankAccountView) },
      reconciliation: {
        ledgerBalance,
        driftKobo: money.toKobo(wallet.balance) - money.toKobo(ledgerBalance),
        openDrift: drift,
      },
      pendingWithdrawals,
    },
  });
});

const adjustWallet = asyncHandler(async (req, res) => {
  try {
    const { direction, amount, reason, idempotencyKey } = req.body || {};
    const result = await adjustmentService.adjustWallet({
      walletId: req.params.id,
      direction,
      amount,
      reason,
      idempotencyKey,
      actor: audit.actor(req),
    });
    res.status(result.replayed ? 200 : 201).json({
      success: true,
      message: result.replayed
        ? "This adjustment was already applied"
        : `Wallet ${direction === "credit" ? "credited" : "debited"}`,
      data: result,
    });
  } catch (err) {
    respondWith(res, err, adjustmentService.AdjustmentError);
  }
});

/** Run the wallet/ledger reconciliation for one wallet now instead of at 02:00. */
const reconcileWallet = asyncHandler(async (req, res) => {
  validateMongodbId(req.params.id);
  const wallet = await Wallet.findById(req.params.id, "user balance").lean();
  if (!wallet) return res.status(404).json({ success: false, message: "Wallet not found" });

  await audit.verifyWalletHealth(wallet.user);
  const [ledgerBalance, openDrift] = await Promise.all([
    audit.ledgerBalance(wallet.user),
    WalletDrift.findOne({ wallet: wallet._id, status: { $in: ["open", "investigating"] } }).lean(),
  ]);
  const driftKobo = money.toKobo(wallet.balance) - money.toKobo(ledgerBalance);

  res.json({
    success: true,
    message: driftKobo === 0 ? "Wallet matches the ledger" : "Wallet does not match the ledger",
    data: { walletBalance: wallet.balance, ledgerBalance, driftKobo, openDrift },
  });
});

// ── Drift records ─────────────────────────────────────────────────────────────

const DRIFT_STATUSES = WalletDrift.schema.path("status").enumValues;

const listWalletDrifts = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  if (req.query.status !== undefined && req.query.status !== "") {
    if (!DRIFT_STATUSES.includes(req.query.status)) {
      return res.status(400).json({ success: false, message: `status must be one of: ${DRIFT_STATUSES.join(", ")}` });
    }
    filter.status = req.query.status;
  }
  const [drifts, total, open, investigating] = await Promise.all([
    WalletDrift.find(filter)
      .populate("user", "fullName firstname lastname email")
      .populate("resolvedBy", "fullName firstname lastname email")
      .sort({ lastDetectedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    WalletDrift.countDocuments(filter),
    WalletDrift.countDocuments({ status: "open" }),
    WalletDrift.countDocuments({ status: "investigating" }),
  ]);
  res.json({
    success: true,
    data: {
      drifts: drifts.map((d) => ({ ...d, drift: money.fromKobo(d.driftKobo) })),
      pagination: paginated(total, page, limit, drifts.length, skip),
      counts: { open, investigating },
    },
  });
});

const updateWalletDrift = asyncHandler(async (req, res) => {
  validateMongodbId(req.params.id);
  const { status, resolutionNotes } = req.body || {};
  if (!DRIFT_STATUSES.includes(status) || status === "open") {
    return res.status(400).json({ success: false, message: "status must be investigating, resolved or accepted" });
  }
  const notes = typeof resolutionNotes === "string" ? resolutionNotes.trim() : "";
  if ((status === "resolved" || status === "accepted") && !notes) {
    return res.status(400).json({ success: false, message: "resolutionNotes is required to close a drift" });
  }

  const drift = await WalletDrift.findById(req.params.id);
  if (!drift) return res.status(404).json({ success: false, message: "Drift record not found" });
  if (["resolved", "accepted"].includes(drift.status)) {
    return res.status(409).json({ success: false, message: `This drift is already ${drift.status}` });
  }

  const before = { status: drift.status };
  drift.status = status;
  if (notes) drift.resolutionNotes = notes;
  if (status === "resolved" || status === "accepted") {
    drift.resolvedAt = new Date();
    drift.resolvedBy = req.user._id;
  }
  await drift.save();

  audit.log({
    action: "finance.wallet_drift_updated",
    actor: audit.actor(req),
    resource: { type: "wallet", id: drift.wallet },
    changes: { before, after: { status } },
    metadata: { driftId: String(drift._id), driftKobo: drift.driftKobo, resolutionNotes: notes || undefined },
  });
  res.json({ success: true, message: `Drift marked ${status}`, data: drift });
});

// ── Withdrawals ───────────────────────────────────────────────────────────────

// UI status → ledger filter. "awaiting" and "in_transit" are both `pending`
// rows; the payout sub-status tells them apart.
const WITHDRAWAL_STATUS_FILTERS = {
  awaiting: { status: "pending", "payout.status": { $ne: "in_transit" } },
  in_transit: { status: "pending", "payout.status": "in_transit" },
  completed: { status: "completed" },
  cancelled: { status: "cancelled" },
  failed: { status: "failed" },
  reversed: { status: "reversed" },
};

const withdrawalView = (txn, walletsByUser) => {
  const owner = txn.entries.find((e) => e.account === "wallet_vendor")?.userId ?? null;
  const ownerId = owner?._id ?? owner;
  const wallet = ownerId ? walletsByUser.get(String(ownerId)) : null;
  const bank = wallet?.bankAccounts?.find((a) => a.isDefault) || wallet?.bankAccounts?.[0] || null;
  const isPending = txn.status === "pending";
  return {
    transactionId: txn.transactionId,
    reference: txn.reference,
    user: owner,
    walletId: wallet?._id ?? null,
    ...payoutService.amountsOf(txn),
    currency: txn.currency,
    status: isPending ? (txn.payout?.status === "in_transit" ? "in_transit" : "awaiting") : txn.status,
    payout: txn.payout?.status ? txn.payout : null,
    // Where an approval would send the money (only meaningful while pending).
    destination: isPending && bank ? bankAccountView(bank) : null,
    notes: txn.metadata?.notes ?? null,
    approvedBy: txn.audit?.approvedBy ?? null,
    approvedAt: txn.audit?.approvedAt ?? null,
    createdAt: txn.createdAt,
    updatedAt: txn.updatedAt,
  };
};

const listWithdrawals = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const status = req.query.status || "";
  if (status && !WITHDRAWAL_STATUS_FILTERS[status]) {
    return res.status(400).json({
      success: false,
      message: `status must be one of: ${Object.keys(WITHDRAWAL_STATUS_FILTERS).join(", ")}`,
    });
  }

  const and = [payoutService.WITHDRAWAL];
  if (status) and.push(WITHDRAWAL_STATUS_FILTERS[status]);
  const userIds = await matchingUserIds(req.query.search);
  if (userIds) and.push({ entries: { $elemMatch: { account: "wallet_vendor", userId: { $in: userIds } } } });
  const filter = { $and: and };

  const [rows, total, counts] = await Promise.all([
    Transaction.find(filter)
      .populate("entries.userId", "fullName firstname lastname email mobile")
      .populate("audit.approvedBy", "fullName firstname lastname email")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Transaction.countDocuments(filter),
    Promise.all(
      ["awaiting", "in_transit"].map((s) =>
        Transaction.countDocuments({ ...payoutService.WITHDRAWAL, ...WITHDRAWAL_STATUS_FILTERS[s] }),
      ),
    ),
  ]);

  const ownerIds = rows
    .map((t) => t.entries.find((e) => e.account === "wallet_vendor")?.userId)
    .filter(Boolean)
    .map((u) => u._id ?? u);
  const wallets = await Wallet.find({ user: { $in: ownerIds } }, "user bankAccounts").lean();
  const walletsByUser = new Map(wallets.map((w) => [String(w.user), w]));

  res.json({
    success: true,
    data: {
      withdrawals: rows.map((t) => withdrawalView(t, walletsByUser)),
      pagination: paginated(total, page, limit, rows.length, skip),
      counts: { awaiting: counts[0], inTransit: counts[1] },
    },
  });
});

/** Ask the provider about an in-transit payout now (the cron does this every 5 min). */
const recheckWithdrawal = asyncHandler(async (req, res) => {
  const txn = await Transaction.findOne({
    ...payoutService.WITHDRAWAL,
    transactionId: String(req.params.transactionId),
  });
  if (!txn) return res.status(404).json({ success: false, message: "Withdrawal not found" });
  if (txn.status !== "pending" || txn.payout?.status !== "in_transit") {
    return res.status(409).json({ success: false, message: "Only payouts in transit can be re-checked" });
  }

  let result;
  try {
    result = await payoutService.refreshPayout(txn, { source: "admin", actor: audit.actor(req) });
  } catch (err) {
    return res.status(502).json({ success: false, message: `Could not reach ${txn.payout.provider}: ${err.message}` });
  }

  const updated = await Transaction.findById(txn._id).lean();
  res.json({
    success: true,
    message:
      result?.result === "unqueryable"
        ? `${txn.payout.provider} can't be asked about this transfer yet; its webhook will confirm it`
        : `Payout is ${updated.payout?.status ?? updated.status}`,
    data: { result: result?.result ?? null, status: updated.status, payout: updated.payout },
  });
});

// ── Bill payments ─────────────────────────────────────────────────────────────

const BILL_STATUSES = BillPayment.schema.path("status").enumValues;
const BILL_TYPES = BillPayment.schema.path("serviceType").enumValues;

const listBillPayments = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};
  for (const [param, allowed] of [["status", BILL_STATUSES], ["serviceType", BILL_TYPES]]) {
    const value = req.query[param];
    if (value === undefined || value === "") continue;
    if (!allowed.includes(value)) {
      return res.status(400).json({ success: false, message: `${param} must be one of: ${allowed.join(", ")}` });
    }
    filter[param] = value;
  }
  const userIds = await matchingUserIds(req.query.search);
  if (userIds) filter.user = { $in: userIds };

  const [payments, total] = await Promise.all([
    BillPayment.find(filter)
      // PINs and meter tokens are the purchased goods; keep them off list views.
      .select("-pin -deliveryToken -vtpassResponse")
      .populate("user", "fullName firstname lastname email mobile")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    BillPayment.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: {
      payments,
      pagination: paginated(total, page, limit, payments.length, skip),
      filters: { statuses: BILL_STATUSES, serviceTypes: BILL_TYPES },
    },
  });
});

module.exports = {
  reverseTransaction,
  getWallet,
  adjustWallet,
  reconcileWallet,
  listWalletDrifts,
  updateWalletDrift,
  listWithdrawals,
  recheckWithdrawal,
  listBillPayments,
  bankAccountView,
};
