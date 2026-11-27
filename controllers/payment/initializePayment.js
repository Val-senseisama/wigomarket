const asyncHandler = require("express-async-handler");
const Order = require("../../models/orderModel");
const { validateMongodbId } = require("../../utils/validateMongodbId");
const audit = require("../../services/auditService");
const { startOrderPayment, PaymentStartError } = require("../../services/orderPaymentInit");

/**
 * @function initializePayment
 * @description Start (or retry) a hosted checkout for one of the buyer's
 *   orders. See services/orderPaymentInit.
 *
 * @param {string} req.body.orderId - Order ID to pay for
 * @returns {Object} - { payment_url, reference, provider, orderId, amount }
 */
const initializePayment = asyncHandler(async (req, res) => {
  const { orderId } = req.body;

  if (!orderId) {
    return res.status(400).json({ success: false, message: "Order ID is required" });
  }
  validateMongodbId(orderId);

  const order = await Order.findById(orderId).populate("orderedBy", "fullName email mobile");
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  if (order.orderedBy._id.toString() !== req.user._id.toString()) {
    return res.status(403).json({
      success: false,
      message: "Access denied. This order doesn't belong to you.",
    });
  }

  try {
    const data = await startOrderPayment({ order, buyer: order.orderedBy, actor: audit.actor(req) });
    return res.json({ success: true, message: "Payment initialized successfully", data });
  } catch (err) {
    if (err instanceof PaymentStartError) {
      return res.status(err.status).json({ success: false, message: err.message });
    }
    throw err;
  }
});

module.exports = initializePayment;
