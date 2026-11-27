/**
 * The buyer's cart: one document per user (models/cartModel), one line per
 * product version — a single product has one line; a "variable" product has one
 * line per variant chosen (Size L / Brown and Size M / Brown are two lines).
 *
 * Rules every cart endpoint shares:
 *   - A line's store always comes from the product, never from the client — it
 *     decides which seller is paid for the order line.
 *   - Prices are never trusted from storage on read: the cart view prices each
 *     line at the product's (or the chosen variant's) current listedPrice. The
 *     stored `price` / `cartTotal` are recomputed on every write, and checkout
 *     prices again inside its transaction.
 *   - A line that can no longer be bought (out of stock, not enough stock,
 *     product or shop hidden, the chosen version withdrawn) stays in the cart,
 *     flagged, and is left out of every total — it is not silently deleted.
 *     Only lines whose product was deleted are pruned.
 *   - "Add Order" / "Remove Order" is the line's `selected` flag. Checkout
 *     orders the selected, available lines only and removes just those from the
 *     cart. An unavailable line is never selected: the view unselects it.
 */
const Cart = require("../models/cartModel");
const Product = require("../models/productModel");
const money = require("../utils/money");
const { serializeBuyerCard, buyerPricing } = require("../utils/productSerializer");
const { isStorePublic } = require("../utils/storeVisibility");
const { markViewerState } = require("../utils/viewerProductState");
const { findVariant, variantLabel, combinationKey } = require("../utils/productVariants");

const PRODUCT_FIELDS =
  "title images listedPrice listedCompareAtPrice price quantity productType optionTypes variants rating status store";

const ISSUE_MESSAGES = {
  unavailable: "This product is no longer available",
  out_of_stock: "Out of stock",
  insufficient_stock: "Only a few left — reduce the quantity",
  choose_option: "Choose an option (size, colour…) for this product",
  option_unavailable: "This option is no longer sold — choose another",
};

/** Thrown for a request the client can fix; carries an HTTP status. */
class CartError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

/** Same version? Same product and the same option combination. */
const lineKey = (productId, options) => `${productId}|${combinationKey(options || [])}`;
const sameLine = (line, productId, options) =>
  lineKey(String(line.product), line.options) === lineKey(String(productId), options);

/**
 * Price, stock and checkout status of one cart line against its product as it
 * is now. `product.store` must be populated for the shop-visibility check.
 *
 * @returns {{ variant, issue, unitPrice, vendorUnitPrice, wasUnitPrice, stock }}
 */
const resolveLine = (product, line) => {
  if (!product) {
    return { variant: null, issue: "unavailable", unitPrice: 0, vendorUnitPrice: 0, wasUnitPrice: null, stock: 0 };
  }
  const variable = (product.productType || "single") === "variable";
  const variant = variable
    ? findVariant(product, { variantId: line.variant, options: line.options })
    : null;
  const priced = variant || product;
  const stock = Math.max(0, (variant ? variant.quantity : product.quantity) ?? 0);
  const pricing = buyerPricing(priced);

  let issue = null;
  if (product.status === "hidden" || !isStorePublic(product.store)) issue = "unavailable";
  else if (variable && !variant) issue = line.options?.length ? "option_unavailable" : "choose_option";
  else if (stock <= 0) issue = "out_of_stock";
  else if (line.count > stock) issue = "insufficient_stock";

  return {
    variant,
    issue,
    unitPrice: pricing.listedPrice,
    vendorUnitPrice: priced.price ?? 0,
    wasUnitPrice: pricing.listedCompareAtPrice,
    stock,
  };
};

const loadProducts = async (ids, session) => {
  if (!ids.length) return new Map();
  const query = Product.find({ _id: { $in: ids } }, PRODUCT_FIELDS)
    .populate("store", "name isVisible status address location mobile fulfilmentOptions")
    .lean();
  if (session) query.session(session);
  const products = await query;
  return new Map(products.map((p) => [String(p._id), p]));
};

/**
 * Every line of the user's cart resolved against current products.
 * Lines whose product was deleted are pruned from the cart for good.
 *
 * @returns {Promise<Array<{ line, product, resolved }>>}
 */
const resolveCart = async (userId, { session } = {}) => {
  const query = Cart.findOne({ owner: userId }, "products").lean();
  if (session) query.session(session);
  const cart = await query;
  const raw = cart?.products || [];
  const byId = await loadProducts(raw.map((l) => l.product), session);

  const gone = raw.filter((l) => !byId.has(String(l.product))).map((l) => l.product);
  if (gone.length) {
    const prune = Cart.updateOne({ owner: userId }, { $pull: { products: { product: { $in: gone } } } });
    if (session) prune.session(session);
    await prune;
  }

  return raw
    .filter((l) => byId.has(String(l.product)))
    .map((line) => {
      const product = byId.get(String(line.product));
      return { line, product, resolved: resolveLine(product, line) };
    });
};

/**
 * Totals for a set of resolved lines — the Order Summary panel.
 *   subtotal  at the "was" price where there is one, else the price paid
 *   discount  what the slashed prices save (0 when none)
 *   total     what is charged for the items: subtotal − discount
 * The delivery fee is not known until checkout (it needs the address).
 */
const summarize = (entries) => {
  const total = money.sum(entries, (e) => money.multiply(e.resolved.unitPrice, e.line.count));
  const subtotal = money.sum(entries, (e) =>
    money.multiply(e.resolved.wasUnitPrice ?? e.resolved.unitPrice, e.line.count),
  );
  return {
    lineCount: entries.length,
    itemCount: entries.reduce((n, e) => n + e.line.count, 0),
    subtotal,
    discount: money.subtract(subtotal, total),
    itemsTotal: total,
  };
};

/**
 * The cart screen.
 *
 * @returns {Promise<Object>} {
 *   items: [{ lineId, productId, product (buyer card), variant, count,
 *             unitPrice, lineTotal, store, selected, available, issue,
 *             issueMessage, maxQuantity }],
 *   itemCount, lineCount, cartTotal, currency, hasUnavailableItems,
 *   summary: { lineCount, itemCount, subtotal, discount, deliveryFee: null,
 *              total, currency, canCheckout } }
 */
const cartView = async (userId) => {
  const entries = await resolveCart(userId);

  // Unavailable lines cannot stay selected (the screen offers no "Remove
  // Order" on them, so they would block checkout with no way out).
  const stale = entries.filter((e) => e.line.selected && e.resolved.issue).map((e) => e.line._id);
  if (stale.length) {
    await Cart.updateOne(
      { owner: userId },
      { $set: { "products.$[l].selected": false } },
      { arrayFilters: [{ "l._id": { $in: stale } }] },
    );
    for (const e of entries) if (stale.includes(e.line._id)) e.line.selected = false;
  }

  const items = entries.map(({ line, product, resolved }) => {
    const card = serializeBuyerCard(product);
    const options = resolved.variant?.options || line.options || [];
    return {
      lineId: line._id,
      productId: product._id,
      product: card,
      variant:
        options.length || resolved.variant
          ? {
              id: resolved.variant?._id ?? null,
              options,
              label: variantLabel(options),
              image: resolved.variant?.image || null,
            }
          : null,
      count: line.count,
      unitPrice: resolved.unitPrice,
      compareAtUnitPrice: resolved.wasUnitPrice,
      lineTotal: money.multiply(resolved.unitPrice, line.count),
      store: card.store,
      selected: Boolean(line.selected),
      available: resolved.issue === null,
      issue: resolved.issue,
      issueMessage: resolved.issue ? ISSUE_MESSAGES[resolved.issue] : null,
      maxQuantity: resolved.stock,
    };
  });

  // Same heart/cart fields as every other product card.
  await markViewerState(userId, items.map((i) => i.product));

  const payable = entries.filter((e) => !e.resolved.issue);
  const chosen = payable.filter((e) => e.line.selected);
  const totals = summarize(chosen);

  return {
    items,
    itemCount: payable.reduce((n, e) => n + e.line.count, 0),
    lineCount: items.length,
    cartTotal: money.sum(payable, (e) => money.multiply(e.resolved.unitPrice, e.line.count)),
    currency: "NGN",
    hasUnavailableItems: payable.length !== items.length,
    summary: {
      lineCount: totals.lineCount,
      itemCount: totals.itemCount,
      subtotal: totals.subtotal,
      discount: totals.discount,
      deliveryFee: null,
      total: totals.itemsTotal,
      currency: "NGN",
      canCheckout: chosen.length > 0,
    },
  };
};

/**
 * A product a buyer may put in the cart, with its store populated.
 * @returns {Promise<Object|null>}
 */
const findBuyableProduct = async (productId) => {
  const product = await Product.findById(productId, PRODUCT_FIELDS)
    .populate("store", "name isVisible status")
    .lean();
  if (!product || product.status === "hidden" || !isStorePublic(product.store)) return null;
  return product;
};

/**
 * Re-price every line at its current listedPrice and recompute cartTotal,
 * then save. Lines are priced even if unavailable; checkout rejects those.
 */
const repriceAndSave = async (cart) => {
  const ids = cart.products.map((l) => l.product);
  const products = await Product.find({ _id: { $in: ids } }, "listedPrice price store productType variants").lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));
  for (const line of cart.products) {
    const product = byId.get(String(line.product));
    if (!product) continue;
    const variant =
      product.productType === "variable"
        ? findVariant(product, { variantId: line.variant, options: line.options })
        : null;
    line.price = money.multiply(buyerPricing(variant || product).listedPrice, line.count);
    line.store = product.store; // always the product's own shop
    if (variant) line.variant = variant._id; // follow a re-created variant id
  }
  cart.cartTotal = money.sum(cart.products, (l) => l.price || 0);
  await cart.save();
};

const optionNames = (product) =>
  (product.optionTypes || []).map((t) => t.name).join(" and ") || "an option";

/**
 * Add `count` units of a product — of one version, for a variable product —
 * on top of any already in the cart.
 *
 * @param {Object} [choice]
 * @param {string} [choice.variantId]  A variant id from the product detail.
 * @param {Array}  [choice.options]    Or the options: [{ name, value }].
 * @param {boolean} [choice.select]    Also tick "Add Order" on the line.
 * @throws {CartError}
 */
const addToCart = async (userId, productId, count, choice = {}) => {
  const product = await findBuyableProduct(productId);
  if (!product) throw new CartError(404, "Product not found");

  let variant = null;
  if ((product.productType || "single") === "variable") {
    if (!choice.variantId && !choice.options) {
      throw new CartError(400, `Choose ${optionNames(product)} first`, "variant_required");
    }
    variant = findVariant(product, choice);
    if (!variant) {
      throw new CartError(400, "That combination is not available — choose another", "variant_not_found");
    }
  }
  const options = variant ? variant.options : [];
  const stock = Math.max(0, (variant ? variant.quantity : product.quantity) ?? 0);

  const cart =
    (await Cart.findOne({ owner: userId })) ||
    new Cart({ owner: userId, products: [], cartTotal: 0 });

  const line = cart.products.find((l) => sameLine(l, productId, options));
  const newCount = (line?.count || 0) + count;

  if (stock <= 0) {
    throw new CartError(400, variant ? "This option is out of stock" : "This product is out of stock");
  }
  if (newCount > stock) {
    throw new CartError(
      400,
      `Only ${stock} in stock${line ? ` and you already have ${line.count} in your cart` : ""}`,
    );
  }

  if (line) {
    line.count = newCount;
    if (choice.select) line.selected = true;
  } else {
    cart.products.push({
      product: productId,
      count,
      store: product.store._id,
      price: 0,
      variant: variant?._id ?? null,
      options,
      selected: Boolean(choice.select),
    });
  }

  await repriceAndSave(cart);
};

/**
 * The line a request means: `lineId`, or `productId` when that product has a
 * single line in the cart.
 * @throws {CartError}
 */
const findLine = (cart, { lineId, productId }) => {
  const lines = cart?.products || [];
  if (lineId) {
    const line = lines.find((l) => String(l._id) === String(lineId));
    if (!line) throw new CartError(404, "Item not found in cart");
    return line;
  }
  const matches = lines.filter((l) => String(l.product) === String(productId));
  if (!matches.length) throw new CartError(404, "Product not found in cart");
  if (matches.length > 1) {
    throw new CartError(409, "This product is in your cart in more than one option — send lineId", "line_ambiguous");
  }
  return matches[0];
};

/**
 * Set a line's quantity. 0 removes the line.
 * @param {{ lineId?: string, productId?: string }} ref
 * @throws {CartError}
 */
const setCartQuantity = async (userId, ref, count) => {
  const cart = await Cart.findOne({ owner: userId });
  const line = findLine(cart, ref);

  if (count === 0) {
    cart.products = cart.products.filter((l) => l !== line);
    return repriceAndSave(cart);
  }

  const product = await Product.findById(line.product, "quantity productType variants").lean();
  if (!product) throw new CartError(404, "Product not found");
  const variant =
    product.productType === "variable"
      ? findVariant(product, { variantId: line.variant, options: line.options })
      : null;
  if (product.productType === "variable" && !variant) {
    throw new CartError(400, ISSUE_MESSAGES.option_unavailable);
  }
  const stock = Math.max(0, (variant ? variant.quantity : product.quantity) ?? 0);
  if (count > stock) throw new CartError(400, `Only ${stock} in stock`);
  line.count = count;
  await repriceAndSave(cart);
};

/**
 * Remove a line by lineId, or every line of a product by productId.
 * Idempotent.
 */
const removeFromCart = async (userId, id) => {
  const cart = await Cart.findOne({ owner: userId });
  if (!cart) return;
  const before = cart.products.length;
  cart.products = cart.products.filter(
    (l) => String(l._id) !== String(id) && String(l.product) !== String(id),
  );
  if (cart.products.length !== before) await repriceAndSave(cart);
};

/**
 * "Add Order" / "Remove Order": tick or untick lines for checkout.
 *
 * @param {{ lineIds?: string[], all?: boolean }} target
 * @param {boolean} selected
 * @throws {CartError} when a named line is missing, or cannot be bought and
 *   `selected` is true. `all: true` selects only the available lines.
 */
const setSelection = async (userId, { lineIds, all }, selected) => {
  const entries = await resolveCart(userId);
  let targets;
  if (all) {
    targets = selected ? entries.filter((e) => !e.resolved.issue) : entries;
  } else {
    const wanted = new Set(lineIds.map(String));
    targets = entries.filter((e) => wanted.has(String(e.line._id)));
    if (targets.length !== wanted.size) throw new CartError(404, "Item not found in cart");
    const blocked = selected ? targets.find((e) => e.resolved.issue) : null;
    if (blocked) {
      throw new CartError(
        400,
        `${blocked.product.title}: ${ISSUE_MESSAGES[blocked.resolved.issue]}`,
        blocked.resolved.issue,
      );
    }
  }
  if (!targets.length) return;
  await Cart.updateOne(
    { owner: userId },
    { $set: { "products.$[l].selected": Boolean(selected) } },
    { arrayFilters: [{ "l._id": { $in: targets.map((e) => e.line._id) } }] },
  );
};

/** Parse a quantity from a request: a whole number ≥ min, or null. */
const parseCount = (raw, { min = 1 } = {}) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= 10000 ? n : null;
};

module.exports = {
  cartView,
  resolveCart,
  resolveLine,
  summarize,
  addToCart,
  setCartQuantity,
  removeFromCart,
  setSelection,
  parseCount,
  CartError,
  ISSUE_MESSAGES,
};
