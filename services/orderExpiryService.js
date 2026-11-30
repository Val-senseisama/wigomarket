/**
 * @file orderExpiryService.js
 * @description Cancelling orders that were never paid: the buyer backing out,
 * and the system expiring unpaid online orders so they stop holding stock.
 *
 * An unpaid online order takes its stock at checkout (services/checkoutService)
 * and sellers never see it until it is paid (utils/sellerOrderVisibility), so
 * without expiry nobody could release that stock.
 *
 * Before an order with an opened checkout is cancelled, its provider is asked
 * whether it was paid after all; a paid one is settled instead. A payment that
 * still lands after cancellation revives the order if its stock is still there
 * (services/orderPaymentSettlement).
 */
const mongoose = require("mongoose");
const Order = require("../models/orderModel");
const appConfig = require("../config/appConfig");
const audit = require("./auditService");
const { transitionOrder, STATUS } = require("./orderTransitionService");
const { ROLE } = require("../utils/orderStatus");
const { PaymentStatus } = require("../utils/constants");
const { publishStoreOrderEvent } = require("./storeOrderEvents");

const MINUTE = 60 * 1000;
const UNPAID_STATUSES = [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED];

const ttlMs = () => appConfig.checkout.unpaidOrderTtlMinutes * MINUTE;
const graceMs = () => appConfig.checkout.checkoutGraceMinutes * MINUTE;

class OrderCancelError extends Error {
  constructor(statusCode, message, code) {
    super(message);
    this.name = "OrderCancelError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const isOnline = (order) => order.paymentMethod !== "cash";
const isUnpaid = (order) => UNPAID_STATUSES.includes(order.paymentStatus);

/** The last moment a payment may be started for this order. */
const paymentStartDeadline = (order) => new Date(new Date(order.createdAt).getTime() + ttlMs());

/**
 * When an unpaid online order expires: the start deadline, or the checkout
 * grace after the last checkout opened, whichever is later. Null for orders
 * that never expire (cash, or already paid).
 */
const unpaidExpiresAt = (order) => {
  if (!isOnline(order) || !isUnpaid(order)) return null;
  const started = order.paymentIntent?.initializedAt
    ? new Date(order.paymentIntent.initializedAt).getTime() + graceMs()
    : 0;
  return new Date(Math.max(paymentStartDeadline(order).getTime(), started));
};

/**
 * Cancel an order that has not been paid, putting its stock back.
 *
 * @param {Object} opts
 * @param {string} opts.orderId
 * @param {string} opts.role - ROLE.BUYER or ROLE.SYSTEM
 * @param {Object} opts.actor - audit actor
 * @param {string} opts.reason
 * @param {Object} [opts.match] - extra conditions the order must meet (e.g. { orderedBy })
 * @returns {Promise<{ result: "cancelled"|"paid"|"skipped", order? }>}
 *   "paid": the provider had taken the payment; the order is now settled.
 *   "skipped": the order no longer qualifies (paid, confirmed or cancelled meanwhile).
 * @throws {OrderCancelError} 409 busy when a payment check holds the order;
 *   502 when the provider cannot be asked.
 */
async function cancelUnpaidOrder({ orderId, role, actor, reason, match = {} }) {
  const qualifies = {
    _id: orderId,
    ...match,
    orderStatus: STATUS.PENDING,
    $or: [{ paymentMethod: "cash" }, { paymentStatus: { $in: UNPAID_STATUSES } }],
  };

  // The same lock the pending-payment cron uses, so the two never race on
  // asking the provider about one order.
  const locked = await Order.findOneAndUpdate(
    { ...qualifies, processingLock: { $ne: true } },
    { $set: { processingLock: true } },
    { new: true },
  );
  if (!locked) {
    if (await Order.exists({ ...qualifies, processingLock: true })) {
      throw new OrderCancelError(409, "This order's payment is being checked. Try again in a minute.", "busy");
    }
    return { result: "skipped" };
  }

  try {
    if (isOnline(locked) && locked.paymentIntent?.provider) {
      const { findOrderCharge, settleOrderPayment } = require("./orderPaymentSettlement");
      let found;
      try {
        found = await findOrderCharge(locked);
      } catch (err) {
        throw new OrderCancelError(502, "Could not confirm whether this order was paid. Try again shortly.", "provider_unavailable");
      }
      if (found?.charge.status === "succeeded") {
        const settled = await settleOrderPayment({
          orderId: locked._id,
          provider: found.provider,
          charge: found.charge,
          source: role === ROLE.SYSTEM ? "cron" : "cancel",
          actor,
        });
        return { result: "paid", order: settled.order };
      }
    }

    let cancelled = null;
    const session = await mongoose.startSession();
    try {
      // Re-read inside the transaction: a payment settling concurrently
      // conflicts on the order document, the transaction retries, and the
      // re-read then sees it paid and leaves it alone.
      await session.withTransaction(async () => {
        cancelled = null;
        const current = await Order.findOne(qualifies).select("_id").session(session);
        if (!current) return;
        cancelled = await transitionOrder({
          orderId,
          toStatus: STATUS.CANCELLED,
          role,
          actor,
          reason,
          session,
        });
      });
    } finally {
      await session.endSession();
    }

    if (!cancelled) return { result: "skipped" };
    publishStoreOrderEvent(orderId);
    return { result: "cancelled", order: cancelled };
  } finally {
    await Order.updateOne({ _id: orderId, processingLock: true }, { $set: { processingLock: false } });
  }
}

/**
 * Cron: cancel unpaid online orders past their expiry (unpaidExpiresAt).
 * @returns {Promise<{ cancelled: number, paid: number, failed: number }>}
 */
async function expireUnpaidOrders({ now = new Date(), limit = 50 } = {}) {
  const startCutoff = new Date(now.getTime() - ttlMs());
  const checkoutCutoff = new Date(now.getTime() - graceMs());
  const actor = { userId: null, role: "system", ip: "cron" };

  const due = await Order.find({
    paymentMethod: { $ne: "cash" },
    paymentStatus: { $in: UNPAID_STATUSES },
    orderStatus: STATUS.PENDING,
    createdAt: { $lt: startCutoff },
    $or: [
      { "paymentIntent.initializedAt": { $exists: false } },
      { "paymentIntent.initializedAt": null },
      { "paymentIntent.initializedAt": { $lt: checkoutCutoff } },
    ],
    processingLock: { $ne: true },
  })
    .select("_id")
    .sort({ createdAt: 1 })
    .limit(limit)
    .lean();

  const tally = { cancelled: 0, paid: 0, failed: 0 };
  for (const { _id } of due) {
    try {
      const { result } = await cancelUnpaidOrder({
        orderId: _id,
        role: ROLE.SYSTEM,
        actor,
        reason: "payment_timeout",
      });
      if (result === "cancelled") tally.cancelled += 1;
      if (result === "paid") tally.paid += 1;
    } catch (err) {
      // Left for the next run (provider down, lock held, ...).
      tally.failed += 1;
      audit.error({
        action: "order.expiry_failed",
        actor,
        resource: { type: "order", id: _id },
        metadata: { error: err.message },
      });
    }
  }
  return tally;
}

module.exports = {
  cancelUnpaidOrder,
  expireUnpaidOrders,
  unpaidExpiresAt,
  paymentStartDeadline,
  OrderCancelError,
  UNPAID_STATUSES,
};
