/**
 * A shop's public rating: its products' reviews plus the reviews of the
 * seller itself (models/storeReviewModel → store.sellerRating), every review
 * counting once.
 *
 *   count   — product reviews across the shop's unhidden products + active seller reviews
 *   average — all those reviews' average star rating, to one decimal
 *
 * Out-of-stock products still count: a shop's reviews don't disappear when an
 * item sells out. Hidden products don't — the public can't see them.
 *
 * Every public place that shows a shop's rating (home cards, store page) uses
 * this so the numbers agree.
 */
const mongoose = require("mongoose");

/** Product $match for a store's rating (and the base for its public products). */
const RATED_PRODUCT_MATCH = { status: { $ne: "hidden" } };

/** Combine product totals with a store's sellerRating. */
const blend = (productCount, productWeighted, sellerRating) => {
  const sellerCount = sellerRating?.count || 0;
  const count = productCount + sellerCount;
  if (!count) return { average: 0, count: 0 };
  const weighted = productWeighted + (sellerRating?.average || 0) * sellerCount;
  return { average: Math.round((weighted / count) * 10) / 10, count };
};

/**
 * $addFields entries computing `rating` for a store document from an array of
 * its products that carry `rating.average` and `rating.count`, plus the
 * store's own `sellerRating`.
 * @param {string} products - aggregation path of the array, e.g. "$products"
 */
const ratingFields = (products = "$products") => {
  const sellerCount = { $ifNull: ["$sellerRating.count", 0] };
  const count = { $add: [{ $sum: `${products}.rating.count` }, sellerCount] };
  return {
    "rating.count": count,
    "rating.average": {
      $cond: {
        if: { $gt: [count, 0] },
        then: {
          $divide: [
            {
              $add: [
                {
                  $sum: {
                    $map: {
                      input: products,
                      as: "p",
                      in: { $multiply: ["$$p.rating.average", "$$p.rating.count"] },
                    },
                  },
                },
                { $multiply: [{ $ifNull: ["$sellerRating.average", 0] }, sellerCount] },
              ],
            },
            count,
          ],
        },
        else: 0,
      },
    },
  };
};

/**
 * The rating for one store.
 * @param {string|ObjectId} storeId
 * @param {{average:number,count:number}} [sellerRating] - the store's sellerRating, if already loaded
 * @returns {Promise<{average: number, count: number}>}
 */
const getStoreRating = async (storeId, sellerRating) => {
  const Product = mongoose.model("Product");
  const id = new mongoose.Types.ObjectId(String(storeId));
  const [[row], store] = await Promise.all([
    Product.aggregate([
      { $match: { store: id, ...RATED_PRODUCT_MATCH, "rating.count": { $gt: 0 } } },
      {
        $group: {
          _id: null,
          count: { $sum: "$rating.count" },
          weighted: { $sum: { $multiply: ["$rating.average", "$rating.count"] } },
        },
      },
    ]),
    sellerRating
      ? { sellerRating }
      : mongoose.model("Store").findById(id).select("sellerRating").lean(),
  ]);
  return blend(row?.count || 0, row?.weighted || 0, store?.sellerRating);
};

module.exports = { RATED_PRODUCT_MATCH, ratingFields, getStoreRating };
