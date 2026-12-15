const mongoose = require("mongoose");

/**
 * Seller (shop) reviews — the "rate this seller" button on a shop card.
 * One per (buyer × store): a buyer who reviews again updates their review.
 *
 * Only buyers with a delivered order from the shop may review it; the
 * controller enforces this and records that order.
 *
 * The hooks below recompute `store.sellerRating`, which utils/storeRating
 * blends with the shop's product reviews into the public shop rating.
 */
const storeReviewSchema = new mongoose.Schema(
  {
    store: { type: mongoose.Schema.Types.ObjectId, ref: "Store", required: true, index: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    // The delivered order that verified the purchase.
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 1000, default: "" },
    status: {
      type: String,
      enum: ["active", "hidden", "reported"],
      default: "active",
      index: true,
    },
    // Admin moderation (PUT /api/admin/reviews/store/:id/status).
    moderatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    moderatedAt: Date,
    moderationNote: String,
  },
  { timestamps: true },
);

storeReviewSchema.index({ store: 1, user: 1 }, { unique: true });
storeReviewSchema.index({ store: 1, status: 1, createdAt: -1 });
storeReviewSchema.index({ store: 1, status: 1, rating: -1 });

async function recomputeSellerRating(storeId) {
  try {
    const [stat] = await mongoose.model("StoreReview").aggregate([
      { $match: { store: storeId, status: "active" } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ]);
    await mongoose.model("Store").updateOne(
      { _id: storeId },
      {
        "sellerRating.average": stat ? Math.round(stat.avg * 10) / 10 : 0,
        "sellerRating.count": stat ? stat.count : 0,
      },
    );
  } catch (err) {
    console.error("storeReview: failed to recompute seller rating:", err.message);
  }
}

storeReviewSchema.post("save", async function () {
  await recomputeSellerRating(this.store);
});
storeReviewSchema.post("findOneAndUpdate", async function (doc) {
  if (doc) await recomputeSellerRating(doc.store);
});
storeReviewSchema.post("findOneAndDelete", async function (doc) {
  if (doc) await recomputeSellerRating(doc.store);
});

module.exports = mongoose.model("StoreReview", storeReviewSchema);
