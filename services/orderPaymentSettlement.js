/**
 * @file orderPaymentSettlement.js
 * @description Books a verified card payment against its order — the one place
 * an order becomes Paid. Used by the client verify endpoint, the webhook
 * processor and the pending-payment cron, which used to carry three copies of
 * this with three different idempotency keys.
 *
 * Callers pass a charge the provider has already confirmed (status
 * "succeeded", from provider.verifyCharge). Nothing here calls the provider.
 *
 * ONE CHARGE, SEVERAL ORDERS: a checkout makes one order per shop and one
 * charge pays them all (services/orderPaymentInit). Settlement books every
 * order that carries the charge's reference, in one transaction, or none.
 *
 * EXACTLY ONCE: every path writes the same `metadata.externalEventId` per
 * order (`<provider>:charge:<providerTransactionId>:<orderId>`), which is
 * unique on Transaction, and the orders are re-read inside the session, so a
 * verify racing a webhook books the payment once and the loser sees
 * `already_paid`.
 */

const mongoose = require("mongoose");
const Order = require("../models/orderModel");
const Transaction = require("../models/transactionModel");
const VATConfig = require("../models/vatConfigModel");
const { calculateCommissionBreakdown } = require("./commissionService");
const { resolveVendorPayouts, creditVendorWallets, primaryVendor } = require("./vendorPayoutService");
const { orderPaymentEntries } = require("./orderPaymentLedger");
const { PaymentStatus, OrderStatus } = require("../utils/constants");
const { MakeID } = require("../Helpers/Helpers");
const money = require("../utils/money");
const audit = require("./auditService");
const { notifyAdmins } = require("./alertService");
const { publishStoreOrderEvent, EVENT } = require("./storeOrderEvents");
const { takeOrderStock, StockUnavailableError } = require("./orderStock");
const { STATUS, normalizeStatus } = require("../utils/orderStatus");

class SettlementError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "SettlementError";
    this.code = code; // "reference_mismatch" | "currency_mismatch" | "amount_mismatch" | "order_not_found" | "order_cancelled" | "partially_paid"
  }
}

const chargeEventId = (provider, providerTransactionId) => `${provider}:charge:${providerTransactionId}`;

/** Every checkout reference this order has handed to a provider. */
function orderReferences(order) {
  const pi = order.paymentIntent ?? {};
  return new Set([pi.id, pi.reference, ...(pi.references ?? [])].filter(Boolean).map(String));
}

/** Find the order a provider reference belongs to. */
function findOrderByReference(reference) {
  return Order.findOne({
    $or: [{ "paymentIntent.references": reference }, { "paymentIntent.reference": reference }, { "paymentIntent.id": reference }],
  });
}

// How many of an order's most recent checkout attempts verification asks about.
const MAX_REFERENCES_CHECKED = 5;

/**
 * Ask the order's provider about its checkout attempts, newest first, and
 * return the first succeeded charge — or, if none succeeded, the newest
 * attempt's answer. Returns null for an order that never reached checkout.
 *
 * Verification is always by our own references, never by an id the client
 * sends, so a charge can only ever be claimed by the order that opened it.
 */
async function findOrderCharge(order) {
  const pi = order.paymentIntent ?? {};
  const providerName = pi.provider;
  if (!providerName) return null;
  const provider = require("./payments").getProvider(providerName);

  const references = (pi.references?.length ? [...pi.references] : [pi.reference ?? pi.id]).filter(Boolean).reverse();
  let newest = null;
  for (const reference of references.slice(0, MAX_REFERENCES_CHECKED)) {
    const charge = await provider.verifyCharge({ reference });
    if (charge.status === "succeeded") return { provider: providerName, charge };
    newest ??= charge;
  }
  return newest && { provider: providerName, charge: newest };
}

/** The ledger idempotency key for one order paid by one charge. Unique on Transaction. */
const orderEventId = (provider, providerTransactionId, orderId) =>
  `${chargeEventId(provider, providerTransactionId)}:${orderId}`;

const referenceFilter = (reference) => ({
  $or: [
    { "paymentIntent.references": reference },
    { "paymentIntent.reference": reference },
    { "paymentIntent.id": reference },
  ],
});

/**
 * The orders one charge pays: those of the order's checkout group that carry
 * the charge's reference — the set the checkout was opened for
 * (services/orderPaymentInit). An order outside any group stands alone.
 * Empty when the order does not carry the reference itself.
 */
async function chargedOrderIds(orderId, reference, session = null) {
  const order = await Order.findById(orderId).select("checkoutGroup orderedBy").session(session).lean();
  if (!order) return [];
  const rows = await Order.find({
    ...(order.checkoutGroup ? { checkoutGroup: order.checkoutGroup, orderedBy: order.orderedBy } : { _id: order._id }),
    ...referenceFilter(String(reference)),
  })
    .select("_id")
    .sort({ _id: 1 })
    .session(session)
    .lean();
  return rows.map((r) => r._id);
}

/**
 * Book a confirmed charge against every order it paid — one order per shop
 * of a checkout — in one transaction: one ledger Transaction per order, each
 * order's sellers credited, every order marked Paid.
 *
 * @param {Object} args
 * @param {string} args.orderId        - any order the charge paid
 * @param {string} args.provider       - adapter name that took the charge
 * @param {Object} args.charge         - provider.verifyCharge() result with status "succeeded"
 * @param {string} args.source         - "verify" | "webhook" | "cron" | "cancel" (ledger notes + audit)
 * @param {Object} args.actor          - audit actor
 * @returns {Promise<{ result: "settled"|"already_paid", order, orders, transaction, vat? }>}
 *   `order`/`transaction` are for `orderId`; `orders` all the charge paid.
 */
async function settleOrderPayment({ orderId, provider, charge, source, actor }) {
  if (charge?.status !== "succeeded" || !charge.providerTransactionId) {
    throw new Error("settleOrderPayment needs a succeeded charge with a provider transaction id");
  }
  const eventIdOf = (id) => orderEventId(provider, charge.providerTransactionId, id);

  // Cheap pre-checks outside the session.
  const candidateIds = await chargedOrderIds(orderId, charge.reference);
  if (candidateIds.length) {
    const existing = await Transaction.findOne({ "metadata.externalEventId": { $in: candidateIds.map(eventIdOf) } });
    if (existing) {
      const orders = await Order.find({ _id: { $in: candidateIds } }).sort({ _id: 1 });
      return {
        result: "already_paid",
        order: orders.find((o) => String(o._id) === String(orderId)) || (await Order.findById(orderId)),
        orders,
        transaction: existing,
      };
    }
  }

  const vatConfig = await VATConfig.getActiveConfig();

  let outcome;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const ids = await chargedOrderIds(orderId, charge.reference, session);
      if (!ids.length && !(await Order.exists({ _id: orderId }).session(session))) {
        throw new SettlementError(`Order ${orderId} not found`, "order_not_found");
      }

      // The charge must be for this order, not some other paid checkout.
      if (!ids.some((id) => String(id) === String(orderId))) {
        throw new SettlementError(`Charge reference ${charge.reference} does not belong to order ${orderId}`, "reference_mismatch");
      }

      const orders = await Order.find({ _id: { $in: ids } })
        .populate("orderedBy", "fullName email mobile")
        .populate("products.product", "title listedPrice price store")
        .populate("deliveryAgent", "fullName email mobile")
        .sort({ _id: 1 })
        .session(session);

      const paid = orders.filter((o) => o.paymentStatus === PaymentStatus.PAID);
      if (paid.length === orders.length) {
        outcome = { result: "already_paid", order: orders.find((o) => String(o._id) === String(orderId)), orders, transaction: null };
        return;
      }
      // Some of what this charge covers was paid by another charge.
      if (paid.length) {
        throw new SettlementError(
          `Orders ${paid.map((o) => o._id).join(", ")} were already paid by another charge`,
          "partially_paid",
        );
      }

      // The amount check below is only meaningful in the orders' currency: a
      // 6,600 charge in another currency must not settle ₦6,600 of orders.
      const currencies = new Set(orders.map((o) => String(o.paymentIntent.currency || "NGN").toUpperCase()));
      const expectedCurrency = [...currencies][0];
      if (currencies.size !== 1 || !charge.currency || String(charge.currency).toUpperCase() !== expectedCurrency) {
        throw new SettlementError(
          `Currency mismatch: expected ${[...currencies].join("/")}, got ${charge.currency ?? "none"}`,
          "currency_mismatch",
        );
      }

      // Guard against paying a cheap checkout and claiming dear orders.
      const expected = money.sum(orders, (o) => o.paymentIntent.amount);
      if (!money.equals(charge.amount, expected)) {
        throw new SettlementError(`Amount mismatch: expected ${expected}, got ${charge.amount}`, "amount_mismatch");
      }

      // Paid after it was cancelled (expired unpaid, or cancelled by the buyer
      // or seller while the payment was in flight). Its stock went back at
      // cancellation, so take it again before reviving the order; if it has
      // gone, the payment cannot be honoured and an admin must refund it.
      const revived = orders.filter((o) => normalizeStatus(o.orderStatus) === STATUS.CANCELLED);
      for (const order of revived) {
        try {
          await takeOrderStock(order, session);
        } catch (err) {
          if (!(err instanceof StockUnavailableError)) throw err;
          throw new SettlementError(
            `Order ${order._id} was cancelled before its payment arrived and its items are no longer in stock`,
            "order_cancelled",
          );
        }
      }
      const revivedIds = new Set(revived.map((o) => String(o._id)));

      const updatedOrders = [];
      const transactions = [];
      let vatOfRequested;
      for (const order of orders) {
        const commission = calculateCommissionBreakdown(order);
        const vatAmount = vatConfig ? vatConfig.calculateVAT(order.paymentIntent.amount) : 0;

        // One payout per store, each to that store's owner.
        const vendorPayouts = await resolveVendorPayouts(order, session);
        const vendor = await primaryVendor(vendorPayouts, session);
        const vatResponsibility =
          vatConfig && vendor ? vatConfig.getVATResponsibility(vendor, order.paymentIntent.amount) : "platform";

        // Balanced entries; VAT is a memo on `vat`, not ledger lines (see
        // services/orderPaymentLedger).
        const ledger = orderPaymentEntries({ order, payouts: vendorPayouts });

        const transaction = await Transaction.createTransaction(
          {
            transactionId: `PAY_${Date.now()}_${MakeID(16)}`,
            reference: `Payment-${order._id}`,
            type: "order_payment",
            totalAmount: ledger.totalAmount,
            entries: ledger.entries,
            vat: {
              rate: vatConfig?.rates?.standard ?? 7.5,
              amount: vatAmount,
              responsibility: vatResponsibility,
              collected: true,
            },
            commission: {
              platformRate: commission.platformRate,
              platformAmount: ledger.platformAmount,
              vendorAmount: commission.vendorAmount,
              // The delivery fee is held, not paid, at this point.
              dispatchAmount: 0,
            },
            relatedEntity: { type: "order", id: order._id },
            status: "completed",
            metadata: {
              paymentMethod: provider,
              externalTransactionId: charge.providerTransactionId,
              externalEventId: eventIdOf(order._id),
              notes:
                `Payment confirmed by ${source} via ${provider}` +
                (orders.length > 1 ? ` (one charge for ${orders.length} orders)` : "") +
                `; VAT responsibility: ${vatResponsibility}`,
            },
          },
          session,
        );

        await creditVendorWallets(vendorPayouts, session);

        // No rider credit here: the delivery fee is held in accounts_payable and
        // paid to the rider on delivery (dispatchEarningsService).

        const updated = await Order.findByIdAndUpdate(
          order._id,
          {
            $set: {
              paymentStatus: PaymentStatus.PAID,
              "paymentIntent.status": "paid",
              "paymentIntent.provider": provider,
              "paymentIntent.providerTransactionId": charge.providerTransactionId,
              "paymentIntent.paid_at": new Date(),
              "paymentIntent.transaction_id": transaction.transactionId,
              orderStatus: OrderStatus.PENDING,
              processingLock: false,
            },
            ...(revivedIds.has(String(order._id)) && {
              $push: { statusHistory: { status: OrderStatus.PENDING, at: new Date(), role: "system" } },
            }),
          },
          { new: true, session },
        );
        updatedOrders.push(updated);
        transactions.push(transaction);
        if (String(order._id) === String(orderId)) {
          vatOfRequested = { amount: vatAmount, responsibility: vatResponsibility, rate: vatConfig?.rates?.standard ?? 7.5 };
        }
      }

      const at = updatedOrders.findIndex((o) => String(o._id) === String(orderId));
      outcome = {
        result: "settled",
        revived: [...revivedIds],
        order: updatedOrders[at],
        orders: updatedOrders,
        transaction: transactions[at],
        transactions,
        vat: vatOfRequested,
      };
    });
  } catch (err) {
    // Lost the race to another path booking this same charge.
    if (err.code === 11000 && /externalEventId/.test(err.message)) {
      const ids = await chargedOrderIds(orderId, charge.reference);
      return {
        result: "already_paid",
        order: await Order.findById(orderId),
        orders: await Order.find({ _id: { $in: ids } }).sort({ _id: 1 }),
        transaction: await Transaction.findOne({ "metadata.externalEventId": eventIdOf(orderId) }),
      };
    }
    if (err instanceof SettlementError && err.code !== "order_not_found") {
      audit.error({
        action: `payment.${err.code}`,
        actor,
        resource: { type: "order", id: orderId },
        metadata: { provider, source, reference: charge.reference, providerTransactionId: charge.providerTransactionId, amount: charge.amount, error: err.message },
      });
      await notifyAdmins(
        "Card payment could not be booked",
        err.code === "order_cancelled"
          ? `The buyer paid for order ${orderId} after it was cancelled, and its items are no longer in stock. Refund the ${provider} charge ${charge.providerTransactionId} from the ${provider} dashboard.`
          : `A ${provider} charge was confirmed but not booked against its order (${err.code}). The buyer may have been charged; check the order and the ${provider} dashboard.`,
        { orderId: String(orderId), provider, providerTransactionId: charge.providerTransactionId, amount: charge.amount, error: err.message },
      ).catch(() => {});
    }
    throw err;
  } finally {
    await session.endSession();
  }

  if (outcome.result === "already_paid") {
    // The order is paid by a different charge: the buyer paid twice.
    const paidBy = outcome.order?.paymentIntent?.providerTransactionId;
    if (paidBy && String(paidBy) !== String(charge.providerTransactionId)) {
      audit.error({
        action: "payment.duplicate_charge",
        actor,
        resource: { type: "order", id: orderId },
        metadata: { provider, paidBy, duplicate: charge.providerTransactionId, amount: charge.amount },
      });
      await notifyAdmins(
        "Buyer charged twice for one order",
        `Order ${orderId} is already paid, but ${provider} confirmed a second charge for it. Refund the duplicate from the ${provider} dashboard.`,
        { orderId: String(orderId), provider, paidBy, duplicate: charge.providerTransactionId, amount: charge.amount },
      ).catch(() => {});
    }
    return outcome;
  }

  for (const [n, order] of outcome.orders.entries()) {
    // Committed: a paid card order is new to sellers, so it arrives as
    // order.created on their dashboards (fire-and-forget).
    publishStoreOrderEvent(order._id, EVENT.CREATED);

    if (outcome.revived.includes(String(order._id))) {
      audit.log({
        action: "order.revived_by_payment",
        actor,
        resource: { type: "order", id: order._id },
        changes: { before: { orderStatus: STATUS.CANCELLED }, after: { orderStatus: OrderStatus.PENDING } },
        metadata: { provider, providerTransactionId: charge.providerTransactionId, source },
      });
    }

    audit.log({
      action: "payment.verified",
      actor,
      resource: { type: "order", id: order._id },
      changes: {
        after: {
          paymentStatus: "Paid",
          transactionId: outcome.transactions[n].transactionId,
          amount: order.paymentIntent.amount,
          source,
        },
      },
      metadata: { provider, externalTransactionId: charge.providerTransactionId, chargeAmount: charge.amount },
    });

    // Paid now, so riders may take it (unpaid online orders are not offered).
    if (order.deliveryMethod === "delivery_agent") {
      announceToRiders(order).catch((e) => console.log("Notification error:", e.message));
    }
  }

  return outcome;
}

async function announceToRiders(order) {
  const { sendDeliveryAgentNotification } = require("../controllers/notification");
  await sendDeliveryAgentNotification("new_order_available", `New delivery order available: Order #${order.orderNumber}`, {
    orderId: order._id.toString(),
    orderNumber: order.orderNumber,
    deliveryAddress: order.deliveryAddress,
    totalAmount: String(order.paymentIntent.amount),
  });
}

module.exports = {
  settleOrderPayment,
  findOrderCharge,
  findOrderByReference,
  orderReferences,
  chargeEventId,
  orderEventId,
  SettlementError,
};
