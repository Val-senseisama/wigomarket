const asyncHandler = require("express-async-handler");
const Store = require("../../models/storeModel");
const Product = require("../../models/productModel");
const Order = require("../../models/orderModel");
const validateMongodbId = require("../../utils/validateMongodbId");
const { normalizeStatus } = require("../../utils/orderStatus");

/**
 * @function getStoreDetail
 * @description One store with its owner, product counts and order counts by
 *   status, for the admin store screen. The orders themselves come from
 *   `GET /api/admin/orders?store=<id>`.
 * @access Admin only
 */
const getStoreDetail = asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateMongodbId(id);

  const store = await Store.findById(id)
    .populate("owner", "fullName firstname lastname email mobile status")
    .lean();
  if (!store) {
    res.status(404);
    throw new Error("Store not found");
  }

  const [productsByStatus, ordersByStoredStatus] = await Promise.all([
    Product.aggregate([
      { $match: { store: store._id } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]),
    Order.aggregate([
      { $match: { "products.store": store._id } },
      { $group: { _id: "$orderStatus", count: { $sum: 1 } } },
    ]),
  ]);

  // Fold legacy status spellings into the canonical states the UI knows.
  const ordersByStatus = {};
  for (const { _id, count } of ordersByStoredStatus) {
    const status = normalizeStatus(_id);
    ordersByStatus[status] = (ordersByStatus[status] || 0) + count;
  }

  res.json({
    success: true,
    data: {
      store,
      products: {
        total: productsByStatus.reduce((sum, g) => sum + g.count, 0),
        byStatus: productsByStatus,
      },
      orders: {
        total: ordersByStoredStatus.reduce((sum, g) => sum + g.count, 0),
        byStatus: Object.entries(ordersByStatus).map(([status, count]) => ({ _id: status, count })),
      },
    },
  });
});

module.exports = getStoreDetail;
