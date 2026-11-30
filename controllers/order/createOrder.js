const asyncHandler = require("express-async-handler");
const Order = require("../../models/orderModel");
const audit = require("../../services/auditService");
const checkout = require("../../services/checkoutService");
const { DeliveryMethod, PaymentMethod } = require("../../utils/constants");

/**
 * @function createOrder
 * @description Legacy order endpoint (POST /api/order/create). Orders the
 *   cart's selected lines through the same services/checkoutService.placeOrder
 *   as POST /api/checkout/place-order, but takes the old body, records no
 *   customer details and does not start payment — the client calls
 *   POST /api/payment/initialize. New clients use /api/checkout/place-order.
 *
 * @param {string} req.body.paymentMethod - cash | card | bank
 * @param {string} req.body.deliveryMethod - self_delivery | delivery_agent
 * @param {string} req.body.deliveryAddress
 * @param {Object} [req.body.deliveryLocation] - { lat, lng } or { placeId }
 * @param {string} [req.body.deliveryNotes]
 * @param {string} [req.body.clientSideId] - idempotency key
 */
const createOrder = asyncHandler(async (req, res) => {
  const { paymentMethod, deliveryMethod, deliveryAddress, deliveryNotes, deliveryLocation, clientSideId } = req.body;

  if (!paymentMethod || !deliveryMethod || !deliveryAddress) {
    return res.status(400).json({
      success: false,
      message: "Payment method, delivery method, and delivery address are required",
    });
  }
  if (!Object.values(DeliveryMethod).includes(deliveryMethod)) {
    return res.status(400).json({ success: false, message: "Invalid delivery method" });
  }
  if (!["cash", "card", "bank"].includes(paymentMethod) || !Object.values(PaymentMethod).includes(paymentMethod)) {
    return res.status(400).json({ success: false, message: "Invalid payment method" });
  }

  const { value, errors } = checkout.parseCheckoutInput(
    { address: String(deliveryAddress), deliveryLocation, deliveryNotes, deliveryMethod },
    { partial: true },
  );
  if (errors.length) return res.status(400).json({ success: false, message: errors.join("; ") });

  try {
    const result = await checkout.placeOrder({
      user: req.user,
      input: value,
      storedPaymentMethod: paymentMethod,
      startPayment: false,
      clientSideId,
      actor: audit.actor(req),
    });
    const order = await Order.findById(result.order._id)
      .populate("products.product", "title listedPrice images brand")
      .populate("products.store", "name address mobile")
      .populate("orderedBy", "fullName email mobile");
    return res.json({
      success: true,
      message: result.idempotent ? "Order already exists (Idempotent response)" : "Order created successfully",
      data: {
        order,
        // One order per shop; `order` is the first.
        orderIds: result.orders.map((o) => o._id),
        checkoutGroup: result.checkoutGroup,
        totalAmount: result.totalAmount,
        deliveryFee: result.deliveryFee,
        deliveryMethod: order.deliveryMethod,
        nextStep:
          order.deliveryMethod === DeliveryMethod.DELIVERY_AGENT
            ? "Waiting for delivery agent assignment"
            : "Ready for pickup",
      },
    });
  } catch (err) {
    console.error("Order creation failed:", err.message);
    return res
      .status(err instanceof checkout.CheckoutError ? err.status : 400)
      .json({ success: false, message: err.message || "Order creation failed", ...(err.code && typeof err.code === "string" && { code: err.code }) });
  }
});

module.exports = createOrder;
