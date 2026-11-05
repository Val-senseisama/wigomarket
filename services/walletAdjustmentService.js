/**
 * @file walletAdjustmentService.js
 * @description Manual admin credit/debit of a seller or rider wallet
 * (goodwill credits, correcting a drift the reconciliation found, recovering
 * an overpayment).
 *
 * Each adjustment is one balanced `system_adjustment` ledger row with exactly
 * one line on the user's wallet account, so the nightly wallet/ledger
 * reconciliation (auditService.verifyWalletHealth) still matches:
 *
 *   credit:  Dr operating_expenses        Cr wallet_<vendor|dispatch> (user)
 *   debit:   Dr wallet_<vendor|dispatch>  Cr platform_revenue
 *
 * The balance change, the ledger row and the audit entry commit together.
 * A client-supplied idempotency key makes a retried or double-clicked submit
 * return the first result instead of moving money twice.
 */
const mongoose = require("mongoose");
const Transaction = require("../models/transactionModel");
const Wallet = require("../models/walletModel");
const User = require("../models/userModel");
const audit = require("./auditService");
const money = require("../utils/money");
const { MakeID } = require("../Helpers/Helpers");

const DIRECTIONS = ["credit", "debit"];
const MAX_REASON = 500;

class AdjustmentError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "AdjustmentError";
    this.statusCode = statusCode;
  }
}

const eventIdFor = (key) => `admin_adjustment:${key}`;

/** Riders are paid into wallet_dispatch; everyone else into wallet_vendor. */
const walletAccountFor = (roles = []) =>
  roles.includes("dispatch") && !roles.includes("seller") ? "wallet_dispatch" : "wallet_vendor";

const validate = ({ direction, amount, reason, idempotencyKey }) => {
  if (!DIRECTIONS.includes(direction)) throw new AdjustmentError('direction must be "credit" or "debit"');
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw new AdjustmentError("amount must be a positive number");
  }
  // Reject sub-kobo input rather than silently rounding someone's money.
  if (money.fromKobo(money.toKobo(amount)) !== amount) {
    throw new AdjustmentError("amount can have at most 2 decimal places");
  }
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new AdjustmentError("A reason is required");
  if (why.length > MAX_REASON) throw new AdjustmentError(`reason must be at most ${MAX_REASON} characters`);
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(idempotencyKey)) {
    throw new AdjustmentError("idempotencyKey must be 8-64 letters, digits, - or _");
  }
  return { amount: money.round(amount), reason: why };
};

/**
 * @param {object} p
 * @param {string} p.walletId
 * @param {"credit"|"debit"} p.direction
 * @param {number} p.amount naira, > 0, at most 2dp
 * @param {string} p.reason
 * @param {string} p.idempotencyKey
 * @param {object} p.actor audit.actor(req)
 * @returns {Promise<{ transaction, balance, replayed }>}
 */
async function adjustWallet({ walletId, direction, amount: rawAmount, reason: rawReason, idempotencyKey, actor }) {
  const { amount, reason } = validate({ direction, amount: rawAmount, reason: rawReason, idempotencyKey });
  if (!mongoose.isValidObjectId(walletId)) throw new AdjustmentError("Invalid id");

  const eventId = eventIdFor(idempotencyKey);
  const previous = await Transaction.findOne({ "metadata.externalEventId": eventId }).lean();
  if (previous) {
    const wallet = await Wallet.findById(walletId, "balance").lean();
    return { transaction: previous, balance: wallet?.balance ?? null, replayed: true };
  }

  const wallet = await Wallet.findById(walletId);
  if (!wallet) throw new AdjustmentError("Wallet not found", 404);
  if (wallet.status !== "active") {
    throw new AdjustmentError(`Wallet is ${wallet.status}; reactivate it before adjusting the balance`, 409);
  }
  const owner = await User.findById(wallet.user, "role email").lean();
  const account = walletAccountFor(owner?.role);

  const entries =
    direction === "credit"
      ? [
          { account: "operating_expenses", debit: amount, credit: 0, description: `Admin credit: ${reason}` },
          { account, userId: wallet.user, debit: 0, credit: amount, description: `Admin credit: ${reason}` },
        ]
      : [
          { account, userId: wallet.user, debit: amount, credit: 0, description: `Admin debit: ${reason}` },
          { account: "platform_revenue", debit: 0, credit: amount, description: `Admin debit: ${reason}` },
        ];

  const session = await mongoose.startSession();
  let transaction;
  let balance;
  try {
    await session.withTransaction(async () => {
      const fresh = await Wallet.findById(wallet._id).session(session);
      if (direction === "credit") {
        // Not an earning: keeps metadata.totalEarnings honest.
        balance = await fresh.creditEarning(amount, session, false);
      } else {
        const available = money.subtract(fresh.balance, fresh.limits?.minimumBalance ?? 0);
        if (money.lt(available, amount)) {
          throw new AdjustmentError(
            `Only ${available} can be debited (balance ${fresh.balance}, minimum balance ${fresh.limits?.minimumBalance ?? 0})`,
            409,
          );
        }
        balance = (await fresh.deductFunds(amount, "adjustment", session)).balance;
      }

      transaction = await Transaction.createTransaction(
        {
          transactionId: `ADJ_${Date.now()}_${MakeID(12)}`,
          reference: `Admin-${direction}-${idempotencyKey}`,
          type: "system_adjustment",
          totalAmount: amount,
          entries,
          relatedEntity: { type: "adjustment", id: wallet._id },
          status: "completed",
          audit: { createdBy: actor?.userId ?? undefined },
          metadata: { paymentMethod: "admin_adjustment", notes: reason, externalEventId: eventId },
        },
        session,
      );

      await audit.logWithSession(
        {
          action: `finance.wallet_${direction}_adjustment`,
          actor,
          resource: { type: "wallet", id: wallet._id, displayName: owner?.email },
          changes: { after: { balance } },
          metadata: { amount, reason, transactionId: transaction.transactionId, account },
        },
        session,
      );
    });
  } catch (err) {
    // A concurrent submit with the same key won the unique externalEventId.
    if (err?.code === 11000 && String(err.message).includes("externalEventId")) {
      const winner = await Transaction.findOne({ "metadata.externalEventId": eventId }).lean();
      const current = await Wallet.findById(walletId, "balance").lean();
      return { transaction: winner, balance: current?.balance ?? null, replayed: true };
    }
    throw err;
  } finally {
    await session.endSession();
  }

  return { transaction: transaction.toObject(), balance, replayed: false };
}

module.exports = { adjustWallet, AdjustmentError, walletAccountFor };
