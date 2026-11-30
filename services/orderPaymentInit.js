/**
 * Start a hosted checkout with the active payment provider. Shared by
 * POST /api/payment/initialize (pay / retry from the orders screen) and
 * POST /api/checkout/place-order (pay straight after placing).
 *
 * One checkout pays every unpaid order of the order's checkout group (one
 * order per shop, services/checkoutService): the buyer pays once.
 *
 * Each call opens a fresh checkout under a new reference
 * (`<group or paymentIntent.id>-<random>`): providers refuse to reuse a
 * reference, and a buyer who closed the tab must be able to try again. The
 * reference is pushed onto `paymentIntent.references` of every order it pays
 * *before* the provider is called, so a webhook for it still finds them; the
 * orders carrying a reference are exactly what its charge pays for
 * (services/orderPaymentSettlement).
 */
const crypto = require("crypto");
const Order = require("../models/orderModel");
const payments = require("./payments");
const audit = require("./auditService");
const money = require("../utils/money");
const { PaymentStatus } = require("../utils/constants");

class PaymentStartError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const UNPAID = [PaymentStatus.UNPAID, PaymentStatus.PENDING, PaymentStatus.FAILED];

/** Orders of the same checkout this payment also covers: online, unpaid, not cancelled. */
const payableGroup = async (order) => {
  if (!order.checkoutGroup) return [order];
  const siblings = await Order.find({
    checkoutGroup: order.checkoutGroup,
    orderedBy: order.orderedBy?._id || order.orderedBy,
    paymentMethod: { $ne: "cash" },
    paymentStatus: { $in: UNPAID },
    orderStatus: { $ne: "cancelled" },
  }).sort({ _id: 1 });
  return siblings.some((o) => String(o._id) === String(order._id)) ? siblings : [order, ...siblings];
};

/**
 * @param {Object} params
 * @param {Object} params.order  Order document (hydrated or lean) — any order of the group
 * @param {Object} params.buyer  { _id, email, mobile, fullName }
 * @param {Object} [params.actor] audit actor
 * @returns {Promise<{ payment_url, reference, provider, orderId, orderIds, amount }>}
 * @throws {PaymentStartError}
 */
async function startOrderPayment({ order, buyer, actor }) {
  if (order.paymentStatus === PaymentStatus.PAID) {
    throw new PaymentStartError(400, "Order is already paid");
  }
  if (order.paymentMethod === "cash") {
    throw new PaymentStartError(400, "This order is cash on delivery");
  }
  if (order.orderStatus === "cancelled") {
    throw new PaymentStartError(400, "This order was cancelled");
  }
  // Past this the order is about to expire and give its stock back; a
  // checkout opened now could be paid for an order that no longer exists.
  const { paymentStartDeadline } = require("./orderExpiryService");
  if (order.createdAt && Date.now() > paymentStartDeadline(order).getTime()) {
    throw new PaymentStartError(400, "This order has expired. Please place it again.");
  }

  const orders = await payableGroup(order);
  const orderIds = orders.map((o) => o._id);
  const provider = payments.getProvider();
  const orderId = String(order._id);
  const totalAmount = money.sum(orders, (o) => o.paymentIntent.amount);
  const reference = `${order.checkoutGroup || order.paymentIntent.id}-${crypto.randomBytes(4).toString("hex")}`;

  // Record the reference first: if we crash after the provider call, the
  // webhook and the cron can still tie the charge to these orders.
  await Order.updateMany(
    { _id: { $in: orderIds } },
    {
      $set: {
        "paymentIntent.provider": provider.name,
        "paymentIntent.reference": reference,
        "paymentIntent.initializedAt": new Date(),
        "paymentIntent.status": PaymentStatus.PENDING,
      },
      $push: { "paymentIntent.references": reference },
    },
  );

  const customerName = [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(" ");
  const numbers = orders.map((o) => `#${o.orderNumber ?? o.paymentIntent.id}`);

  let checkout;
  try {
    checkout = await provider.initializeCheckout({
      reference,
      amount: totalAmount,
      currency: order.paymentIntent.currency || "NGN",
      customer: {
        email: buyer.email,
        phone: order.customer?.phone || buyer.mobile,
        name: customerName || buyer.fullName || "Customer",
      },
      description: `Payment for ${numbers.length > 1 ? "Orders" : "Order"} ${numbers.join(", ")}`,
      redirectUrl: `${process.env.FRONTEND_URL}/payment/callback?orderId=${orderId}`,
      metadata: { orderId, orderIds: orderIds.map(String), userId: String(buyer._id) },
    });
  } catch (err) {
    audit.error({
      action: "payment.initialize_failed",
      actor,
      resource: { type: "order", id: orderId },
      metadata: { provider: provider.name, reference, orderIds: orderIds.map(String), error: err.message },
    });
    throw new PaymentStartError(502, "Could not start payment. Please try again.");
  }

  if (checkout.providerReference) {
    await Order.updateMany(
      { _id: { $in: orderIds } },
      { $set: { "paymentIntent.providerReference": checkout.providerReference } },
    );
  }

  for (const id of orderIds) {
    audit.log({
      action: "payment.initialized",
      actor,
      resource: { type: "order", id },
      changes: { after: { amount: totalAmount, provider: provider.name, reference, paymentStatus: "Pending" } },
      metadata: { orderIds: orderIds.map(String) },
    });
  }

  return {
    payment_url: checkout.checkoutUrl,
    reference,
    provider: provider.name,
    orderId,
    orderIds,
    amount: totalAmount,
  };
}

module.exports = { startOrderPayment, PaymentStartError };
