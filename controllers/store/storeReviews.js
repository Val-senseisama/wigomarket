const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Store = require("../../models/storeModel");
const StoreReview = require("../../models/storeReviewModel");
const Order = require("../../models/orderModel");
const validateMongodbId = require("../../utils/validateMongodbId");
const { isStorePublic } = require("../../utils/storeVisibility");

const SORT_OPTIONS = {
  recent: { createdAt: -1 },
  highest: { rating: -1, createdAt: -1 },
  lowest: { rating: 1, createdAt: -1 },
};

const bad = (res, message) => res.status(400).json({ success: false, message });
const notFound = (res) => res.status(404).json({ success: false, message: "Store not found" });

/** The buyer's delivered order from this shop, if any. */
const deliveredOrderFrom = (userId, storeId) =>
  Order.findOne({ orderedBy: userId, orderStatus: "delivered", "products.store": storeId })
    .select("_id")
    .lean();

/**
 * @function getStoreReviews
 * @description Seller reviews of a shop: summary (seller-review average, count
 *   and star breakdown), a page of reviews and, for a signed-in viewer, their
 *   own review and whether they may review.
 * @route GET /api/store/:id/reviews
 */
const getStoreReviews = asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateMongodbId(id);
  const store = await Store.findById(id).select("status isVisible owner sellerRating").lean();
  if (!isStorePublic(store)) return notFound(res);

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const sortKey = SORT_OPTIONS[req.query.sort] ? req.query.sort : "recent";
  const skip = (page - 1) * limit;

  let star = null;
  if (req.query.rating !== undefined && req.query.rating !== "") {
    star = parseInt(req.query.rating, 10);
    if (!Number.isInteger(star) || star < 1 || star > 5) {
      return bad(res, "rating must be an integer between 1 and 5");
    }
  }

  const storeId = new mongoose.Types.ObjectId(id);
  const base = { store: storeId, status: "active" };
  const filter = star ? { ...base, rating: star } : base;
  const viewer = req.user?._id;

  const [reviews, total, breakdownRaw, myReview, verifyingOrder] = await Promise.all([
    StoreReview.find(filter)
      .sort(SORT_OPTIONS[sortKey])
      .skip(skip)
      .limit(limit)
      .populate("user", "firstname lastname image")
      .select("-__v -order -moderatedBy -moderatedAt -moderationNote")
      .lean(),
    StoreReview.countDocuments(filter),
    StoreReview.aggregate([{ $match: base }, { $group: { _id: "$rating", count: { $sum: 1 } } }]),
    viewer ? StoreReview.findOne({ store: storeId, user: viewer }).select("rating comment status createdAt updatedAt").lean() : null,
    viewer ? deliveredOrderFrom(viewer, storeId) : null,
  ]);

  const breakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const b of breakdownRaw) breakdown[b._id] = b.count;
  const totalPages = Math.ceil(total / limit);

  res.json({
    success: true,
    data: {
      summary: {
        average: store.sellerRating?.average ?? 0,
        count: store.sellerRating?.count ?? 0,
        breakdown,
      },
      reviews,
      viewer: viewer
        ? {
            canReview: Boolean(verifyingOrder) && String(store.owner) !== String(viewer),
            myReview: myReview || null,
          }
        : null,
      appliedFilters: { sort: sortKey, rating: star },
      pagination: {
        currentPage: page,
        totalPages,
        totalResults: total,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    },
  });
});

/**
 * @function createStoreReview
 * @description Rate a seller, or update your rating of them. Needs a delivered
 *   order from the shop; owners can't rate their own shop. A review an admin
 *   hid stays hidden when edited.
 * @route POST /api/store/:id/reviews
 * @body {number} rating 1–5 (required)
 * @body {string} [comment] up to 1000 characters
 */
const createStoreReview = asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateMongodbId(id);
  const { rating, comment } = req.body || {};
  const stars = Number(rating);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return bad(res, "rating must be an integer between 1 and 5");
  }
  if (comment !== undefined && comment !== null && typeof comment !== "string") {
    return bad(res, "comment must be a string");
  }
  const text = (comment || "").trim();
  if (text.length > 1000) return bad(res, "comment must be at most 1000 characters");

  const store = await Store.findById(id).select("status isVisible owner").lean();
  if (!isStorePublic(store)) return notFound(res);
  const userId = req.user._id;
  if (String(store.owner) === String(userId)) {
    return res.status(403).json({ success: false, message: "You can't rate your own shop" });
  }

  const order = await deliveredOrderFrom(userId, store._id);
  if (!order) {
    return res.status(403).json({
      success: false,
      message: "You can only rate a seller after an order from them has been delivered",
    });
  }

  const review = await StoreReview.findOneAndUpdate(
    { store: store._id, user: userId },
    { $set: { order: order._id, rating: stars, comment: text } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  );

  res.status(201).json({ success: true, data: review });
});

module.exports = { getStoreReviews, createStoreReview };
