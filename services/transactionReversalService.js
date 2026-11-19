/**
 * @file transactionReversalService.js
 * @description Admin reversal of a ledger transaction.
 *
 * `Transaction.reverse()` books mirrored entries and moves the affected wallet
 * balances — and nothing else. That is only correct for transactions whose
 * whole effect lives inside our ledger. Reversing anything that also moved
 * money in the outside world would leave the two out of step:
 *
 *   - order_payment: debits the seller without refunding the buyer's card or
 *     touching the order (refunds go through the Refund flow instead);
 *   - wallet_withdrawal: credits the wallet back after the bank transfer
 *     already went out, paying the money twice (failed payouts are returned
 *     by withdrawalPayoutService; pending ones are rejected);
 *   - order_refund / fees / commission / VAT rows: mirror external movements
 *     or are derived from a parent transaction.
 *
 * So only internal bookings are reversible here: manual adjustments
 * (system_adjustment, which includes earlier reversals) and reconciliation
 * entries.
 */
const mongoose = require("mongoose");
const Transaction = require("../models/transactionModel");
const audit = require("./auditService");

const REVERSIBLE_TYPES = ["system_adjustment", "reconciliation"];

const WHY_NOT = {
  order_payment: "Order payments are undone with a refund request, not a reversal",
  order_refund: "Refunds mirror a provider refund and cannot be reversed here",
  wallet_withdrawal:
    "Withdrawals are settled by the payout flow: reject a pending one, or let a failed payout return to the wallet",
};

class ReversalError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "ReversalError";
    this.statusCode = statusCode;
  }
}

/**
 * Reverse a completed, internal-only transaction and record who did it.
 *
 * @param {object} params
 * @param {string} params.transactionId
 * @param {string} params.reason   required, shown on the reversal entries
 * @param {object} params.actor    audit.actor(req)
 * @returns {Promise<{ original, reversal }>}
 */
async function reverseTransaction({ transactionId, reason, actor }) {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ReversalError("A reason is required");
  if (why.length > 500) throw new ReversalError("Reason must be at most 500 characters");

  const existing = await Transaction.findOne({ transactionId: String(transactionId) });
  if (!existing) throw new ReversalError("Transaction not found", 404);
  if (!REVERSIBLE_TYPES.includes(existing.type)) {
    throw new ReversalError(
      WHY_NOT[existing.type] ||
        `${existing.type} transactions cannot be reversed; only ${REVERSIBLE_TYPES.join(", ")} can`,
      409,
    );
  }
  if (existing.status !== "completed") {
    throw new ReversalError(`Only completed transactions can be reversed (this one is ${existing.status})`, 409);
  }

  const session = await mongoose.startSession();
  let reversal;
  try {
    await session.withTransaction(async () => {
      // Re-read inside the transaction so two admins cannot both reverse it.
      const txn = await Transaction.findOne({ _id: existing._id, status: "completed" }).session(session);
      if (!txn) throw new ReversalError("This transaction was already reversed", 409);

      reversal = await txn.reverse(why, actor?.userId ?? null, session);

      await audit.logWithSession(
        {
          action: "finance.transaction_reversed",
          actor,
          resource: { type: "transaction", id: undefined, displayName: txn.transactionId },
          metadata: {
            transactionId: txn.transactionId,
            reversalId: reversal.transactionId,
            type: txn.type,
            totalAmount: txn.totalAmount,
            reason: why,
          },
        },
        session,
      );
    });
  } finally {
    await session.endSession();
  }

  const original = await Transaction.findById(existing._id).lean();
  return { original, reversal: reversal.toObject ? reversal.toObject() : reversal };
}

module.exports = { reverseTransaction, ReversalError, REVERSIBLE_TYPES };
