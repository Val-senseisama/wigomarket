/**
 * Checkout screens — thin wrappers over services/checkoutService.
 */
const asyncHandler = require("express-async-handler");
const audit = require("../services/auditService");
const checkout = require("../services/checkoutService");
const { serializeBuyerOrder } = require("../services/buyerOrderService");

const fail = (res, err) => {
  if (err instanceof checkout.CheckoutError) {
    return res
      .status(err.status)
      .json({ success: false, message: err.message, ...(err.code && { code: err.code }) });
  }
  throw err;
};

/** GET /api/checkout */
const getCheckout = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await checkout.getCheckout(req.user._id) });
});

/** POST /api/checkout/quote */
const quoteCheckout = asyncHandler(async (req, res) => {
  try {
    res.json({ success: true, data: await checkout.quote(req.user._id, req.body || {}) });
  } catch (err) {
    return fail(res, err);
  }
});

/** POST /api/checkout/place-order */
const placeOrder = asyncHandler(async (req, res) => {
  const { value, errors } = checkout.parseCheckoutInput(req.body || {});
  if (errors.length) {
    return res.status(400).json({ success: false, message: errors.join("; "), errors });
  }
  const { clientSideId } = req.body;
  if (clientSideId !== undefined && (typeof clientSideId !== "string" || !clientSideId.trim() || clientSideId.length > 100)) {
    return res.status(400).json({ success: false, message: "clientSideId must be a non-empty string of up to 100 characters" });
  }

  try {
    const online = value.paymentMethod === checkout.PAY.ONLINE;
    const result = await checkout.placeOrder({
      user: req.user,
      input: value,
      storedPaymentMethod: online ? "card" : "cash",
      startPayment: online,
      clientSideId: clientSideId?.trim(),
      actor: audit.actor(req),
    });
    const orders = await Promise.all(result.orders.map((o) => serializeBuyerOrder(o, req.user._id)));
    const many = orders.length > 1;
    return res.status(result.idempotent ? 200 : 201).json({
      success: true,
      message: result.idempotent
        ? "Order already placed"
        : online
          ? `${many ? "Orders" : "Order"} placed — complete payment to confirm ${many ? "them" : "it"}`
          : `${many ? "Orders" : "Order"} placed`,
      data: {
        // One order per shop. `order` is the first, for clients that show one.
        orders,
        order: orders[0],
        checkoutGroup: result.checkoutGroup,
        totals: {
          deliveryFee: result.deliveryFee,
          total: result.totalAmount,
          currency: "NGN",
        },
        // Online: open payment.payment_url — one payment for every order. On
        // "failed_to_start", retry with POST /api/payment/initialize { orderId }.
        payment: result.payment,
        nextStep: online
          ? result.payment?.status === "started"
            ? "redirect_to_payment"
            : "retry_payment"
          : "done",
      },
    });
  } catch (err) {
    return fail(res, err);
  }
});

/** PUT /api/checkout/profile */
const saveCheckoutProfile = asyncHandler(async (req, res) => {
  try {
    res.json({ success: true, message: "Saved for next time", data: await checkout.saveProfile(req.user._id, req.body || {}) });
  } catch (err) {
    return fail(res, err);
  }
});

/** DELETE /api/checkout/profile */
const clearCheckoutProfile = asyncHandler(async (req, res) => {
  await checkout.clearProfile(req.user._id);
  res.json({ success: true, message: "Saved checkout information removed" });
});

module.exports = { getCheckout, quoteCheckout, placeOrder, saveCheckoutProfile, clearCheckoutProfile };
