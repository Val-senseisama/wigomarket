/**
 * Start a hosted checkout for an order with the active payment provider.
 * Shared by POST /api/payment/initialize (pay / retry from the orders screen)
 * and POST /api/checkout/place-order (pay straight after placing the order).
 *
 * Each call opens a fresh checkout under a new reference
 * (`<paymentIntent.id>-<random>`): providers refuse to reuse a reference, and
 * a buyer who closed the tab must be able to try again. Every reference is
 * kept on `paymentIntent.references` *before* the provider is called, so a
 * webhook for any of them still finds the order.
 */
const crypto = require("crypto");
const Order = require("../models/orderModel");
const payments = require("./payments");
const audit = require("./auditService");
const { PaymentStatus } = require("../utils/constants");

class PaymentStartError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {Object} params
 * @param {Object} params.order  Order document (hydrated or lean)
 * @param {Object} params.buyer  { _id, email, mobile, fullName }
 * @param {Object} [params.actor] audit actor
 * @returns {Promise<{ payment_url, reference, provider, orderId, amount }>}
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

  const provider = payments.getProvider();
  const orderId = String(order._id);
  const totalAmount = order.paymentIntent.amount;
  const reference = `${order.paymentIntent.id}-${crypto.randomBytes(4).toString("hex")}`;

  // Record the reference first: if we crash after the provider call, the
  // webhook and the cron can still tie the charge to this order.
  await Order.updateOne(
    { _id: order._id },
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
      description: `Payment for Order #${order.orderNumber ?? order.paymentIntent.id}`,
      redirectUrl: `${process.env.FRONTEND_URL}/payment/callback?orderId=${orderId}`,
      metadata: { orderId, userId: String(buyer._id) },
    });
  } catch (err) {
    audit.error({
      action: "payment.initialize_failed",
      actor,
      resource: { type: "order", id: orderId },
      metadata: { provider: provider.name, reference, error: err.message },
    });
    throw new PaymentStartError(502, "Could not start payment. Please try again.");
  }

  if (checkout.providerReference) {
    await Order.updateOne(
      { _id: order._id },
      { $set: { "paymentIntent.providerReference": checkout.providerReference } },
    );
  }

  audit.log({
    action: "payment.initialized",
    actor,
    resource: { type: "order", id: orderId },
    changes: { after: { amount: totalAmount, provider: provider.name, reference, paymentStatus: "Pending" } },
  });

  return {
    payment_url: checkout.checkoutUrl,
    reference,
    provider: provider.name,
    orderId,
    amount: totalAmount,
  };
}

module.exports = { startOrderPayment, PaymentStartError };
