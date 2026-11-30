/**
 * @file orderStock.js
 * @description Moving an order's stock: putting it back when the order is
 * cancelled, and taking it again when a cancelled order is revived (a payment
 * that arrived after the order expired).
 *
 * Checkout takes stock itself (services/checkoutService), from the cart lines
 * it has just priced; these work from the order's own lines.
 */
const Product = require("../models/productModel");
const { findVariant, variantLabel } = require("../utils/productVariants");

class StockUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "StockUnavailableError";
  }
}

const productIdOf = (item) => item.product?._id || item.product;

/** The order's lines that still point at a product. */
const linesOf = (order) => (order.products || []).filter((item) => item.product);

/** Products (variants only) for the order's variant lines, by id. */
const loadVariantProducts = async (lines, session) => {
  const variantLines = lines.filter((item) => item.options?.length);
  if (!variantLines.length) return new Map();
  const products = await Product.find(
    { _id: { $in: variantLines.map(productIdOf) } },
    "title variants._id variants.options",
  )
    .session(session)
    .lean();
  return new Map(products.map((p) => [String(p._id), p]));
};

/**
 * Put the order's stock back. A variant line goes back to that variant —
 * matched by its options, since a seller's edit may have re-created the
 * variant under a new id. If the seller has since withdrawn that combination
 * there is nowhere to put it, and the product total (always the sum of its
 * variants) is left alone.
 */
const restoreOrderStock = async (order, session) => {
  const lines = linesOf(order);
  const byId = await loadVariantProducts(lines, session);

  const updates = [];
  for (const item of lines) {
    const productId = productIdOf(item);
    if (!item.options?.length) {
      updates.push({
        updateOne: {
          // Guard sold >= count so a double-cancel can never push sold negative.
          filter: { _id: productId, sold: { $gte: item.count } },
          update: { $inc: { quantity: item.count, sold: -item.count } },
        },
      });
      continue;
    }
    const variant = findVariant(byId.get(String(productId)), { variantId: item.variant, options: item.options });
    if (!variant) continue;
    updates.push({
      updateOne: {
        filter: {
          _id: productId,
          sold: { $gte: item.count },
          variants: { $elemMatch: { _id: variant._id, sold: { $gte: item.count } } },
        },
        update: {
          $inc: {
            quantity: item.count,
            sold: -item.count,
            "variants.$[v].quantity": item.count,
            "variants.$[v].sold": -item.count,
          },
        },
        arrayFilters: [{ "v._id": variant._id }],
      },
    });
  }

  if (updates.length) await Product.bulkWrite(updates, { session });
};

/**
 * Take the order's stock again, all or nothing: each decrement is guarded, so
 * any line short of stock throws and the caller's transaction rolls back the
 * lines already taken.
 *
 * @throws {StockUnavailableError}
 */
const takeOrderStock = async (order, session) => {
  const lines = linesOf(order);
  const byId = await loadVariantProducts(lines, session);

  for (const item of lines) {
    const productId = productIdOf(item);
    const n = item.count;
    let variant = null;
    if (item.options?.length) {
      variant = findVariant(byId.get(String(productId)), { variantId: item.variant, options: item.options });
      if (!variant) {
        throw new StockUnavailableError(`${variantLabel(item.options)} is no longer sold`);
      }
    }
    const filter = variant
      ? { _id: productId, quantity: { $gte: n }, variants: { $elemMatch: { _id: variant._id, quantity: { $gte: n } } } }
      : { _id: productId, quantity: { $gte: n } };
    const $inc = variant
      ? { quantity: -n, sold: n, "variants.$[v].quantity": -n, "variants.$[v].sold": n }
      : { quantity: -n, sold: n };
    const result = await Product.updateOne(filter, { $inc }, {
      session,
      ...(variant && { arrayFilters: [{ "v._id": variant._id }] }),
    });
    if (result.modifiedCount !== 1) {
      throw new StockUnavailableError(`Product ${productId} no longer has ${n} in stock`);
    }
  }
};

module.exports = { restoreOrderStock, takeOrderStock, StockUnavailableError };
