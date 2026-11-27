/**
 * Cart endpoints under /api/user. Thin wrappers over services/cartService; each
 * one answers with the same cart view, so the cart screen can re-render from
 * any response.
 */
const asyncHandler = require("express-async-handler");
const validateMongodbId = require("../../utils/validateMongodbId");
const cart = require("../../services/cartService");
const { parseOptionsInput } = require("../../utils/productVariants");
const mongoose = require("mongoose");

const fail = (res, err) => {
  if (err instanceof cart.CartError) {
    return res
      .status(err.status)
      .json({ success: false, message: err.message, ...(err.code && { code: err.code }) });
  }
  throw err;
};

const isId = (v) => typeof v === "string" && mongoose.isValidObjectId(v);

const respond = async (res, userId, message) =>
  res.json({ success: true, ...(message && { message }), data: await cart.cartView(userId) });

/** GET /api/user/get-cart */
const getUserCart = asyncHandler(async (req, res) => respond(res, req.user._id));

/**
 * POST /api/user/add-cart
 * Body: { productId, count = 1, variantId? | options?, select? }. A variable
 * product needs `variantId` or `options` ({ Size: "L", Color: "Brown" } or
 * [{ name, value }]). The legacy { product: { _id, count } } body is still
 * accepted; any client-sent store is ignored.
 */
const addToCart2 = asyncHandler(async (req, res) => {
  const productId = req.body.productId ?? req.body.product?._id;
  const count = cart.parseCount(req.body.count ?? req.body.product?.count ?? 1);
  if (!productId) return res.status(400).json({ success: false, message: "productId is required" });
  if (count === null) {
    return res.status(400).json({ success: false, message: "count must be a whole number of at least 1" });
  }
  validateMongodbId(productId);
  const { variantId } = req.body;
  if (variantId !== undefined && variantId !== null && !isId(variantId)) {
    return res.status(400).json({ success: false, message: "variantId is not a valid id" });
  }
  try {
    await cart.addToCart(req.user._id, productId, count, {
      variantId: variantId || undefined,
      options: parseOptionsInput(req.body.options) || undefined,
      select: req.body.select === true,
    });
  } catch (err) {
    return fail(res, err);
  }
  return respond(res, req.user._id, "Product added to cart");
});

/**
 * PUT /api/user/update-cart — Body: { lineId | productId, newCount }.
 * 0 removes the line. productId works only while that product has one line.
 */
const updateCart = asyncHandler(async (req, res) => {
  const { productId, lineId } = req.body;
  const count = cart.parseCount(req.body.newCount ?? req.body.count, { min: 0 });
  if (!lineId && !productId) {
    return res.status(400).json({ success: false, message: "lineId (or productId) is required" });
  }
  if (count === null) {
    return res.status(400).json({ success: false, message: "newCount must be a whole number of 0 or more" });
  }
  if (!isId(lineId || productId)) {
    return res.status(400).json({ success: false, message: "lineId / productId is not a valid id" });
  }
  try {
    await cart.setCartQuantity(req.user._id, lineId ? { lineId } : { productId }, count);
  } catch (err) {
    return fail(res, err);
  }
  return respond(res, req.user._id, count === 0 ? "Product removed from cart" : "Cart updated");
});

/**
 * DELETE /api/user/cart/:id — a lineId removes that line; a productId removes
 * every line of that product. Idempotent.
 */
const removeFromCart = asyncHandler(async (req, res) => {
  const id = req.params.productId ?? req.body?.lineId ?? req.body?.productId;
  if (!id) return res.status(400).json({ success: false, message: "lineId or productId is required" });
  validateMongodbId(id);
  await cart.removeFromCart(req.user._id, id);
  return respond(res, req.user._id, "Product removed from cart");
});

/**
 * PATCH /api/user/cart/selection — "Add Order" / "Remove Order".
 * Body: { lineIds: [..], selected } or { all: true, selected }.
 */
const setCartSelection = asyncHandler(async (req, res) => {
  const { lineIds, all, selected } = req.body || {};
  if (typeof selected !== "boolean") {
    return res.status(400).json({ success: false, message: "selected must be true or false" });
  }
  if (all !== true) {
    if (!Array.isArray(lineIds) || !lineIds.length || lineIds.length > 200 || !lineIds.every(isId)) {
      return res
        .status(400)
        .json({ success: false, message: "Send lineIds (an array of cart line ids) or all: true" });
    }
  }
  try {
    await cart.setSelection(req.user._id, all === true ? { all: true } : { lineIds }, selected);
  } catch (err) {
    return fail(res, err);
  }
  return respond(res, req.user._id, selected ? "Added to order" : "Removed from order");
});

/** POST /api/user/empty-cart */
const emptyCart = asyncHandler(async (req, res) => {
  const Cart = require("../../models/cartModel");
  await Cart.deleteOne({ owner: req.user._id });
  return respond(res, req.user._id, "Cart emptied");
});

module.exports = { getUserCart, addToCart2, updateCart, removeFromCart, setCartSelection, emptyCart };
