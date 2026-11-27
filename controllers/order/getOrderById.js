const asyncHandler = require("express-async-handler");
const Order = require("../../models/orderModel");
const Store = require("../../models/storeModel");
const { validateMongodbId } = require("../../utils/validateMongodbId");

const idOf = (ref) => String(ref && ref._id ? ref._id : ref);

/**
 * @function getOrderById
 * @description The raw order document, for the people on it: the buyer, the
 *   assigned rider, a seller with items in it, or an admin. Anyone else gets
 *   404, so order ids cannot be probed. Buyers' screens use
 *   GET /api/order/{id}/track instead.
 */
const getOrderById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateMongodbId(id);

  const order = await Order.findById(id)
    .populate("products.product")
    .populate("orderedBy", "fullName email mobile")
    .populate("deliveryAgent", "fullName firstname lastname mobile image modeOfTransport");

  const notFound = () => res.status(404).json({ success: false, message: "Order not found" });
  if (!order) return notFound();

  const me = String(req.user._id);
  const allowed =
    (req.user.role || []).includes("admin") ||
    idOf(order.orderedBy) === me ||
    (order.deliveryAgent && idOf(order.deliveryAgent) === me) ||
    (await Store.exists({ owner: req.user._id, _id: { $in: order.products.map((l) => l.store).filter(Boolean) } }));
  if (!allowed) return notFound();

  res.json(order);
});

module.exports = getOrderById;
