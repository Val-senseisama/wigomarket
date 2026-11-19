const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const { listOrders, OrderQueryError } = require("../../services/orderQueryService");

/**
 * @function listOrders
 * @description Paginated, filterable order list across all stores for admins.
 * @access Admin only
 *
 * Query params: same contract as the seller order list — category, status,
 * orderType, dateFrom, dateTo, search, sortBy, sortOrder, page, limit — plus
 * `store` (orders containing that store's items) and `buyer` (orders placed
 * by that user). Tab counts are scoped to those two filters.
 */
const ID_FILTERS = {
  store: (id) => ({ "products.store": id }),
  buyer: (id) => ({ orderedBy: id }),
};

const listAllOrders = asyncHandler(async (req, res) => {
  const scope = [];
  for (const [param, toFilter] of Object.entries(ID_FILTERS)) {
    const value = req.query[param];
    if (value === undefined || value === "") continue;
    if (!mongoose.isValidObjectId(value)) {
      return res.status(400).json({ success: false, message: `${param} must be a valid id` });
    }
    scope.push(toFilter(new mongoose.Types.ObjectId(String(value))));
  }

  try {
    const result = await listOrders({
      baseFilter: scope.length ? { $and: scope } : {},
      query: req.query,
      role: "admin",
    });
    res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof OrderQueryError) {
      return res
        .status(err.statusCode)
        .json({ success: false, message: err.message });
    }
    throw err;
  }
});

module.exports = listAllOrders;
