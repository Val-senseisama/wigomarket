const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Product = require("../../models/productModel");
const ProductReview = require("../../models/productReviewModel");
const Rating = require("../../models/ratingModel");
const StoreReview = require("../../models/storeReviewModel");
const audit = require("../../services/auditService");
const validateMongodbId = require("../../utils/validateMongodbId");
const { containsFilter } = require("../../utils/searchRegex");
const { bumpCategoryCacheVersion } = require("../../utils/categoryCache");

const paging = (query, defaultLimit = 20) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
};
const pagination = (total, page, limit, count, skip) => ({
  total,
  page,
  pages: Math.ceil(total / limit),
  hasMore: skip + count < total,
});
const reasonOf = (body) => (typeof body?.reason === "string" ? body.reason.trim() : "");

// ── Products ──────────────────────────────────────────────────────────────────

/**
 * Every product on the platform, including hidden ones and those of hidden
 * or suspended shops. Query: search (title/SKU/brand), store, status
 * (active|hidden), moderated (true|false), page, limit.
 */
const listProducts = asyncHandler(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const filter = {};

  const rx = containsFilter(req.query.search);
  if (rx) filter.$or = [{ title: rx }, { sku: rx }, { brand: rx }];
  if (req.query.store) {
    if (!mongoose.isValidObjectId(req.query.store)) {
      return res.status(400).json({ success: false, message: "store must be a valid id" });
    }
    filter.store = req.query.store;
  }
  if (req.query.status) {
    if (!["active", "hidden"].includes(req.query.status)) {
      return res.status(400).json({ success: false, message: "status must be active or hidden" });
    }
    filter.status = req.query.status;
  }
  if (req.query.moderated === "true") filter["moderation.hidden"] = true;
  else if (req.query.moderated === "false") filter["moderation.hidden"] = { $ne: true };

  const [products, total, moderated] = await Promise.all([
    Product.find(filter)
      .select("title slug sku brand images price listedPrice quantity sold status moderation rating store category createdAt")
      .populate("store", "name status isVisible")
      .populate("category", "name")
      .populate("moderation.by", "fullName firstname lastname email")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(filter),
    Product.countDocuments({ "moderation.hidden": true }),
  ]);

  res.json({
    success: true,
    data: { products, pagination: pagination(total, page, limit, products.length, skip), counts: { moderated } },
  });
});

/**
 * Take a product down (or restore it). A takedown keeps the product at status
 * "hidden" — which every public listing and checkout already excludes — and
 * locks it so the seller cannot unhide it.
 */
const setProductModeration = asyncHandler(async (req, res) => {
  validateMongodbId(req.params.id);
  const { hidden } = req.body || {};
  if (typeof hidden !== "boolean") {
    return res.status(400).json({ success: false, message: "hidden must be true or false" });
  }
  const reason = reasonOf(req.body);
  if (hidden && !reason) {
    return res.status(400).json({ success: false, message: "A reason is required to take a product down" });
  }

  const product = await Product.findById(req.params.id);
  if (!product) return res.status(404).json({ success: false, message: "Product not found" });
  const wasHidden = !!product.moderation?.hidden;
  if (wasHidden === hidden) {
    return res.status(409).json({
      success: false,
      message: hidden ? "This product is already taken down" : "This product isn't taken down",
    });
  }

  const before = { status: product.status, moderated: wasHidden };
  if (hidden) {
    product.moderation = {
      hidden: true,
      reason,
      by: req.user._id,
      at: new Date(),
      previousStatus: product.status,
    };
    product.status = "hidden";
  } else {
    product.status = product.moderation?.previousStatus || "active";
    product.moderation = { hidden: false, reason: undefined, by: req.user._id, at: new Date() };
  }
  await product.save();
  await bumpCategoryCacheVersion().catch(() => {});

  audit.log({
    action: hidden ? "admin.product.taken_down" : "admin.product.restored",
    actor: audit.actor(req),
    resource: { type: "product", id: product._id, displayName: product.title },
    changes: { before, after: { status: product.status, moderated: hidden } },
    metadata: { reason: reason || undefined, storeId: String(product.store) },
  });

  res.json({
    success: true,
    message: hidden ? "Product taken down" : "Product restored",
    data: { _id: product._id, status: product.status, moderation: product.moderation },
  });
});

// ── Reviews (product reviews, seller reviews, rider ratings) ────────────────────────────────

const REVIEW_KINDS = {
  product: {
    Model: ProductReview,
    populate: [
      { path: "user", select: "fullName firstname lastname email" },
      { path: "product", select: "title slug store" },
    ],
    text: "comment",
  },
  rider: {
    Model: Rating,
    populate: [
      { path: "customer", select: "fullName firstname lastname email" },
      { path: "deliveryAgent", select: "fullName firstname lastname email" },
      { path: "reports.reporter", select: "fullName firstname lastname email" },
    ],
    text: "review",
  },
  store: {
    Model: StoreReview,
    populate: [
      { path: "user", select: "fullName firstname lastname email" },
      { path: "store", select: "name" },
    ],
    text: "comment",
  },
};
const REVIEW_STATUSES = ["active", "hidden", "reported"];

const listReviews = asyncHandler(async (req, res) => {
  const kind = REVIEW_KINDS[req.params.kind];
  if (!kind) return res.status(404).json({ success: false, message: "Unknown review type" });
  const { page, limit, skip } = paging(req.query);

  const filter = {};
  if (req.query.status) {
    if (!REVIEW_STATUSES.includes(req.query.status)) {
      return res.status(400).json({ success: false, message: `status must be one of: ${REVIEW_STATUSES.join(", ")}` });
    }
    filter.status = req.query.status;
  }
  const rx = containsFilter(req.query.search);
  if (rx) filter[kind.text] = rx;

  const [reviews, total, reported] = await Promise.all([
    kind.Model.find(filter).populate(kind.populate).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    kind.Model.countDocuments(filter),
    kind.Model.countDocuments({ status: "reported" }),
  ]);
  res.json({
    success: true,
    data: { reviews, pagination: pagination(total, page, limit, reviews.length, skip), counts: { reported } },
  });
});

/** Hide or restore a review. Uses save() so the rating aggregates recompute. */
const setReviewStatus = asyncHandler(async (req, res) => {
  const kind = REVIEW_KINDS[req.params.kind];
  if (!kind) return res.status(404).json({ success: false, message: "Unknown review type" });
  validateMongodbId(req.params.id);
  const { status } = req.body || {};
  if (!["active", "hidden"].includes(status)) {
    return res.status(400).json({ success: false, message: "status must be active or hidden" });
  }

  const review = await kind.Model.findById(req.params.id);
  if (!review) return res.status(404).json({ success: false, message: "Review not found" });

  const before = { status: review.status };
  review.status = status;
  review.moderatedBy = req.user._id;
  review.moderatedAt = new Date();
  const note = reasonOf(req.body);
  if (note) review.moderationNote = note;
  await review.save();

  audit.log({
    action: `admin.review.${status === "hidden" ? "hidden" : "restored"}`,
    actor: audit.actor(req),
    resource: { type: "rating", id: review._id },
    changes: { before, after: { status } },
    metadata: { kind: req.params.kind, note: note || undefined },
  });

  res.json({ success: true, message: status === "hidden" ? "Review hidden" : "Review restored", data: review });
});

// ── Categories ────────────────────────────────────────────────────────────────

/** Category list with product and child counts, for the admin category screen. */
const listCategoriesWithCounts = asyncHandler(async (req, res) => {
  const Category = require("../../models/categoryModel");
  const [categories, productCounts] = await Promise.all([
    Category.find().sort({ name: 1 }).lean(),
    Product.aggregate([{ $group: { _id: "$category", count: { $sum: 1 } } }]),
  ]);
  const counts = new Map(productCounts.map((c) => [String(c._id), c.count]));
  const children = new Map();
  for (const c of categories) {
    if (c.parent) children.set(String(c.parent), (children.get(String(c.parent)) || 0) + 1);
  }
  res.json({
    success: true,
    data: categories.map((c) => ({
      ...c,
      productCount: counts.get(String(c._id)) || 0,
      childCount: children.get(String(c._id)) || 0,
    })),
  });
});

module.exports = {
  listProducts,
  setProductModeration,
  listReviews,
  setReviewStatus,
  listCategoriesWithCounts,
};
