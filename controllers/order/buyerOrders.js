/**
 * Buyer order screens — thin wrappers over services/buyerOrderService.
 */
const asyncHandler = require("express-async-handler");
const svc = require("../../services/buyerOrderService");

const fail = (res, err) => {
  if (err instanceof svc.BuyerOrderError) {
    return res
      .status(err.statusCode)
      .json({ success: false, message: err.message, ...(err.code && { code: err.code }) });
  }
  // customerConfirmDelivery throws plain Errors for rule violations.
  if (/does not belong to you|already been marked as delivered/.test(err?.message || "")) {
    return res.status(409).json({ success: false, message: err.message });
  }
  throw err;
};

const actorContext = (req) => ({
  ip: req.ip,
  userAgent: req.headers?.["user-agent"],
});

/** GET /api/order/my-orders */
const getMyOrders = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await svc.listBuyerOrders(req.user._id, req.query) });
});

/** GET /api/order/awaiting-confirmation */
const getAwaitingConfirmation = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await svc.awaitingConfirmation(req.user._id) });
});

/** GET /api/order/:id/track */
const trackOrder = asyncHandler(async (req, res) => {
  try {
    res.json({ success: true, data: await svc.trackOrder(req.params.id, req.user._id) });
  } catch (err) {
    return fail(res, err);
  }
});

/** POST /api/order/:id/delivery-response — { received: boolean, note? } */
const respondToDelivery = asyncHandler(async (req, res) => {
  const { received, note } = req.body || {};
  if (typeof received !== "boolean") {
    return res.status(400).json({ success: false, message: "received must be true or false" });
  }
  try {
    const data = await svc.respondToDelivery({
      orderId: req.params.id,
      userId: req.user._id,
      received,
      note,
      actorContext: actorContext(req),
    });
    res.json({
      success: true,
      message: received
        ? data.delivered
          ? "Delivery confirmed. Thank you!"
          : "Thanks — your confirmation has been recorded."
        : data.message,
      data,
    });
  } catch (err) {
    return fail(res, err);
  }
});

/** POST /api/order/:id/cancel — { reason? } */
const cancelOrder = asyncHandler(async (req, res) => {
  try {
    const data = await svc.cancelOrder({
      orderId: req.params.id,
      userId: req.user._id,
      reason: req.body?.reason,
      actorContext: actorContext(req),
    });
    res.json({ success: true, message: "Order cancelled", data });
  } catch (err) {
    if (err instanceof svc.BuyerOrderError && err.order) {
      return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message, data: err.order });
    }
    return fail(res, err);
  }
});

module.exports = { getMyOrders, getAwaitingConfirmation, trackOrder, respondToDelivery, cancelOrder };
