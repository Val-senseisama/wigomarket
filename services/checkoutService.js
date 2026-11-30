/**
 * Checkout: from the cart's selected lines ("Add Order") to a placed order.
 *
 *   GET  /api/checkout              prefill + options for the three screens
 *   POST /api/checkout/quote        delivery fee and totals for a method/address
 *   POST /api/checkout/place-order  place the order, and start online payment
 *   PUT  /api/checkout/profile      "Save this information for next time"
 *
 * Delivery: "delivery_agent" (WiGo Rider) delivers to the address from the
 * Customer Information step; "self_delivery" means the buyer collects from the
 * seller's shop, whose address is returned as the pick-up point. There are no
 * pick-up stations.
 *
 * Payment: "online" (hosted checkout with the active provider, see
 * services/payments) or "cash" (cash on delivery / at pick-up, subject to
 * appConfig.checkout.cashOnDelivery).
 *
 * placeOrder is the only code that turns a cart into an order. The legacy
 * POST /api/order/create calls it too.
 */
const mongoose = require("mongoose");
const uniqid = require("uniqid");
const Order = require("../models/orderModel");
const Cart = require("../models/cartModel");
const Product = require("../models/productModel");
const User = require("../models/userModel");
const money = require("../utils/money");
const appConfig = require("../config/appConfig");
const deliveryFeeService = require("./deliveryFeeService");
const mapboxService = require("./mapboxService");
const audit = require("./auditService");
const payments = require("./payments");
const { resolveCart, summarize, ISSUE_MESSAGES } = require("./cartService");
const { startOrderPayment, PaymentStartError } = require("./orderPaymentInit");
const { publishStoreOrderEvent, EVENT: ORDER_EVENT } = require("./storeOrderEvents");
const { generateOrderNumber } = require("../utils/generateOrderNumber");
const { isStorePublic } = require("../utils/storeVisibility");
const { FULFILMENT_OPTIONS, FULFILMENT_FOR_DELIVERY_METHOD } = require("../utils/storeSettings");
const { variantLabel } = require("../utils/productVariants");
const { estimateWindow } = require("../utils/deliveryEstimate");
const { PaymentStatus, OrderStatus, DeliveryStatus, DeliveryMethod } = require("../utils/constants");

class CheckoutError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

const PAY = { ONLINE: "online", CASH: "cash" };

const DELIVERY_LABELS = {
  [DeliveryMethod.DELIVERY_AGENT]: "WiGo Rider",
  [DeliveryMethod.SELF_DELIVERY]: "Self Delivery (Pick up products yourself)",
};

// ── Input ────────────────────────────────────────────────────────────────────

const str = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const PHONE = /^\+?[0-9][0-9\s-]{6,19}$/;

/**
 * Validate the checkout form. Returns { value, errors }. With `partial`, every
 * field is optional (saving the profile mid-way).
 */
const parseCheckoutInput = (body = {}, { partial = false } = {}) => {
  const errors = [];
  const c = body.customer || {};
  const value = {
    firstName: str(c.firstName ?? body.firstName, 50),
    lastName: str(c.lastName ?? body.lastName, 50),
    phone: str(c.phone ?? body.phone, 20),
    additionalPhone: str(c.additionalPhone ?? body.additionalPhone, 20),
    address: str(body.address ?? body.deliveryAddress, 300),
    state: str(body.state, 60),
    city: str(body.city, 60),
    location: null,
    deliveryMethod: body.deliveryMethod ?? null,
    paymentMethod: body.paymentMethod ?? null,
    deliveryNotes: str(body.deliveryNotes, 500),
  };

  const loc = body.location ?? body.deliveryLocation;
  if (loc && typeof loc === "object") {
    const lat = Number(loc.lat);
    const lng = Number(loc.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      value.location = { lat, lng };
    } else if (typeof loc.placeId === "string" && loc.placeId.trim()) {
      value.location = { placeId: loc.placeId.trim().slice(0, 200) };
    } else {
      errors.push("location must be { lat, lng } or { placeId }");
    }
  }

  const required = partial ? [] : ["firstName", "lastName", "phone", "address", "state", "city"];
  for (const f of required) if (!value[f]) errors.push(`${f} is required`);
  for (const f of ["phone", "additionalPhone"]) {
    if (value[f] && !PHONE.test(value[f])) errors.push(`${f} is not a valid phone number`);
  }
  if ((value.deliveryMethod !== null || !partial) && !Object.values(DeliveryMethod).includes(value.deliveryMethod)) {
    errors.push(`deliveryMethod must be one of: ${Object.values(DeliveryMethod).join(", ")}`);
  }
  if ((value.paymentMethod !== null || !partial) && !Object.values(PAY).includes(value.paymentMethod)) {
    errors.push(`paymentMethod must be one of: ${Object.values(PAY).join(", ")}`);
  }
  return { value, errors };
};

const fullAddress = (v) => [v.address, v.city, v.state].filter(Boolean).join(", ");

// ── Lines and options ────────────────────────────────────────────────────────

/** The selected cart lines, resolved. */
const selectedEntries = async (userId, session) =>
  (await resolveCart(userId, { session })).filter((e) => e.line.selected);

const storesOf = (entries) => {
  const byId = new Map();
  for (const { product } of entries) {
    if (product.store?._id) byId.set(String(product.store._id), product.store);
  }
  return [...byId.values()];
};

const offers = (store, method) =>
  (store.fulfilmentOptions?.length ? store.fulfilmentOptions : FULFILMENT_OPTIONS).includes(
    FULFILMENT_FOR_DELIVERY_METHOD[method],
  );

/** The two delivery choices, with whether every shop in the order allows it. */
const deliveryOptions = (entries) => {
  const stores = storesOf(entries);
  return Object.values(DeliveryMethod).map((method) => {
    const refusing = stores.filter((s) => !offers(s, method));
    return {
      method,
      label: DELIVERY_LABELS[method],
      available: refusing.length === 0,
      reason: refusing.length
        ? `${refusing.map((s) => s.name).join(", ")} ${refusing.length === 1 ? "does" : "do"} not offer ${
            FULFILMENT_FOR_DELIVERY_METHOD[method]
          }`
        : null,
      // Rider: priced per address (POST /api/checkout/quote). Pick-up: free.
      fee: method === DeliveryMethod.SELF_DELIVERY ? 0 : null,
      estimate: estimateWindow(method),
      ...(method === DeliveryMethod.SELF_DELIVERY && {
        pickupPoints: stores.map((s) => ({
          storeId: s._id,
          name: s.name,
          address: s.address || null,
          mobile: s.mobile || null,
          location:
            s.location?.coordinates?.length === 2
              ? { lat: s.location.coordinates[1], lng: s.location.coordinates[0] }
              : null,
        })),
      }),
    };
  });
};

/** Online always; cash subject to config and the order total. */
const paymentOptions = (total) => {
  const cod = appConfig.checkout.cashOnDelivery;
  let reason = null;
  if (!cod.enabled) reason = "Cash on delivery is not available right now";
  else if (cod.maxAmount > 0 && total !== null && money.gt(total, cod.maxAmount)) {
    reason = `Orders above ₦${cod.maxAmount.toLocaleString("en-NG")} must be paid online`;
  }
  return [
    { method: PAY.ONLINE, label: "Pay online", provider: payments.activeProviderName(), available: true, reason: null },
    { method: PAY.CASH, label: "Cash on Delivery", available: reason === null, reason },
  ];
};

const itemRows = (entries) =>
  entries.map(({ line, product, resolved }) => ({
    lineId: line._id,
    productId: product._id,
    title: product.title,
    image: resolved.variant?.image || (typeof product.images?.[0] === "string" ? product.images[0] : product.images?.[0]?.url) || null,
    variant: variantLabel(resolved.variant?.options || line.options),
    count: line.count,
    unitPrice: resolved.unitPrice,
    lineTotal: money.multiply(resolved.unitPrice, line.count),
    available: resolved.issue === null,
    issueMessage: resolved.issue ? ISSUE_MESSAGES[resolved.issue] : null,
    store: { id: product.store?._id ?? null, name: product.store?.name ?? null },
  }));

const summaryOf = (entries, deliveryFee) => {
  const t = summarize(entries.filter((e) => !e.resolved.issue));
  return {
    lineCount: t.lineCount,
    itemCount: t.itemCount,
    subtotal: t.subtotal,
    discount: t.discount,
    deliveryFee,
    total: deliveryFee === null ? t.itemsTotal : money.add(t.itemsTotal, deliveryFee),
    currency: "NGN",
  };
};

// ── Saved profile ────────────────────────────────────────────────────────────

const profileOf = (user) => {
  const p = user.checkoutProfile || {};
  const [first, ...rest] = String(user.fullName || "").trim().split(/\s+/);
  return {
    saved: Boolean(p.updatedAt),
    firstName: p.firstName || user.firstname || first || null,
    lastName: p.lastName || user.lastname || rest.join(" ") || null,
    phone: p.phone || user.mobile || null,
    additionalPhone: p.additionalPhone || null,
    address: p.address || null,
    state: p.state || user.state || null,
    city: p.city || user.city || null,
    location: p.location?.lat != null ? { lat: p.location.lat, lng: p.location.lng } : null,
    deliveryMethod: p.deliveryMethod || null,
    paymentMethod: p.paymentMethod || null,
  };
};

/** Merge the given fields into the saved profile. Returns the profile view. */
const saveProfile = async (userId, body) => {
  const { value, errors } = parseCheckoutInput(body, { partial: true });
  if (errors.length) throw new CheckoutError(400, errors.join("; "));
  const $set = { "checkoutProfile.updatedAt": new Date() };
  for (const f of ["firstName", "lastName", "phone", "additionalPhone", "address", "state", "city", "deliveryMethod", "paymentMethod"]) {
    if (value[f] !== null) $set[`checkoutProfile.${f}`] = value[f];
  }
  if (value.location?.lat != null) $set["checkoutProfile.location"] = value.location;
  const user = await User.findByIdAndUpdate(userId, { $set }, { new: true })
    .select("fullName firstname lastname mobile state city checkoutProfile")
    .lean();
  return profileOf(user);
};

const clearProfile = (userId) => User.updateOne({ _id: userId }, { $unset: { checkoutProfile: 1 } });

// ── Delivery fee ─────────────────────────────────────────────────────────────

/**
 * Where the rider goes: the buyer's coordinates if known (sent, or looked up
 * from a placeId), else the typed address. Also the GeoJSON point to store on
 * the order. Looked up once per checkout, whatever the number of shops.
 */
const resolveBuyerPoint = async (input) => {
  const loc = input.location;
  let placeDetails = null;
  let target = fullAddress(input);
  if (loc?.lat != null) {
    target = { lat: loc.lat, lng: loc.lng };
  } else if (loc?.placeId) {
    placeDetails = await mapboxService.getPlaceDetails(loc.placeId);
    if (placeDetails) target = { lat: placeDetails.lat, lng: placeDetails.lng };
  }

  let resolvedLocation;
  if (loc?.lat != null) {
    resolvedLocation = { type: "Point", coordinates: [loc.lng, loc.lat], formattedAddress: fullAddress(input) };
  } else if (placeDetails) {
    resolvedLocation = {
      type: "Point",
      coordinates: [placeDetails.lng, placeDetails.lat],
      formattedAddress: placeDetails.formattedAddress,
    };
  }
  return { target, resolvedLocation };
};

/**
 * Rider fee from one shop to the buyer. Deliberately outside any
 * transaction: the Mapbox calls are billed, and withTransaction() re-runs its
 * callback on transient errors.
 */
const riderFee = async (store, target) => {
  const storeLocation =
    store.location?.coordinates?.length === 2
      ? { lat: store.location.coordinates[1], lng: store.location.coordinates[0] }
      : store.address;
  try {
    const feeData = await deliveryFeeService.calculateDeliveryFee(storeLocation, target);
    return {
      deliveryFee: feeData.fee,
      deliveryMetadata: {
        distance: feeData.distance,
        estimatedTime: feeData.estimatedTime,
        calculatedAt: new Date(),
        storeAddress: store.address,
        fallback: feeData.fallback || false,
      },
    };
  } catch (error) {
    if (error.message.includes("exceeds maximum")) {
      throw new CheckoutError(400, `${store.name}: ${error.message}`, "too_far");
    }
    // Maps unavailable: flat fee rather than no order.
    console.warn(`⚠️ Using fallback delivery fee: ${appConfig.delivery.baseFee} NGN (${error.message})`);
    return {
      deliveryFee: appConfig.delivery.baseFee,
      deliveryMetadata: {
        distance: 0,
        estimatedTime: 0,
        calculatedAt: new Date(),
        storeAddress: store.address,
        fallback: true,
        error: error.message,
      },
    };
  }
};

/** The selected lines split by shop, in the order the shops first appear. */
const groupByStore = (entries) => {
  const groups = new Map();
  for (const entry of entries) {
    const id = String(entry.product.store?._id);
    if (!groups.has(id)) groups.set(id, { store: entry.product.store, entries: [] });
    groups.get(id).entries.push(entry);
  }
  return [...groups.values()];
};

/**
 * One shipment per shop: each shop's lines become their own order, with their
 * own rider and delivery fee (free for pick-up).
 *
 * @returns {Promise<{ shipments: Array<{ store, entries, deliveryFee, deliveryMetadata }>, resolvedLocation }>}
 */
const priceShipments = async (entries, input) => {
  const groups = groupByStore(entries);
  if (input.deliveryMethod !== DeliveryMethod.DELIVERY_AGENT) {
    return {
      shipments: groups.map((g) => ({ ...g, deliveryFee: 0, deliveryMetadata: null })),
      resolvedLocation: (await resolveBuyerPoint(input)).resolvedLocation,
    };
  }
  const { target, resolvedLocation } = await resolveBuyerPoint(input);
  const shipments = [];
  for (const g of groups) shipments.push({ ...g, ...(await riderFee(g.store, target)) });
  return { shipments, resolvedLocation };
};

const totalFee = (shipments) => money.sum(shipments, (s) => s.deliveryFee);

/** The per-shop breakdown shown on the summary. */
const shipmentRows = (shipments) =>
  shipments.map((s) => {
    const itemsTotal = summarize(s.entries).itemsTotal;
    return {
      store: { id: s.store?._id ?? null, name: s.store?.name ?? null },
      itemCount: s.entries.reduce((n, e) => n + e.line.count, 0),
      itemsTotal,
      deliveryFee: s.deliveryFee,
      deliveryFeeIsEstimate: Boolean(s.deliveryMetadata?.fallback),
      total: money.add(itemsTotal, s.deliveryFee),
    };
  });

// ── Screens ──────────────────────────────────────────────────────────────────

/** GET /api/checkout */
const getCheckout = async (userId) => {
  const [entries, user] = await Promise.all([
    selectedEntries(userId),
    User.findById(userId).select("fullName firstname lastname mobile state city checkoutProfile").lean(),
  ]);
  const summary = summaryOf(entries, null);
  return {
    profile: profileOf(user || {}),
    items: itemRows(entries),
    summary,
    canPlaceOrder: entries.length > 0 && entries.every((e) => !e.resolved.issue),
    deliveryOptions: deliveryOptions(entries),
    paymentOptions: paymentOptions(summary.total),
  };
};

/** Which lines, which versions, how many — to tell whether the selection changed. */
const lineSignature = (entries) =>
  entries
    .map((e) => `${e.line._id}:${e.line.count}:${e.resolved.variant?._id ?? ""}`)
    .sort()
    .join(",");

/** Lines must be selected, buyable, and every shop must offer the method. */
const assertOrderable = (entries, deliveryMethod) => {
  if (!entries.length) {
    throw new CheckoutError(400, "Add at least one cart item to your order first", "nothing_selected");
  }
  for (const store of storesOf(entries)) {
    if (!isStorePublic(store)) {
      throw new CheckoutError(400, `${store.name} is not taking orders right now. Remove its items to continue.`, "store_unavailable");
    }
    if (!offers(store, deliveryMethod)) {
      throw new CheckoutError(
        400,
        `${store.name} does not offer ${FULFILMENT_FOR_DELIVERY_METHOD[deliveryMethod]}.`,
        "delivery_method_unavailable",
      );
    }
  }
  const blocked = entries.find((e) => e.resolved.issue);
  if (blocked) {
    const label = variantLabel(blocked.resolved.variant?.options || blocked.line.options);
    throw new CheckoutError(
      400,
      `${blocked.product.title}${label ? ` (${label})` : ""}: ${ISSUE_MESSAGES[blocked.resolved.issue]}. Update your cart to continue.`,
      blocked.resolved.issue,
    );
  }
};

/** POST /api/checkout/quote — the Order Summary once a delivery method is picked. */
const quote = async (userId, body) => {
  const deliveryMethod = body.deliveryMethod;
  if (!Object.values(DeliveryMethod).includes(deliveryMethod)) {
    throw new CheckoutError(400, `deliveryMethod must be one of: ${Object.values(DeliveryMethod).join(", ")}`);
  }
  const { value, errors } = parseCheckoutInput(body, { partial: true });
  if (errors.length) throw new CheckoutError(400, errors.join("; "));
  if (deliveryMethod === DeliveryMethod.DELIVERY_AGENT && !value.address && !value.location) {
    throw new CheckoutError(400, "address (or location) is required to price rider delivery");
  }

  const entries = await selectedEntries(userId);
  assertOrderable(entries, deliveryMethod);
  const { shipments } = await priceShipments(entries, { ...value, deliveryMethod });
  const summary = summaryOf(entries, totalFee(shipments));
  return {
    deliveryMethod,
    summary,
    // One order (and, for rider delivery, one rider and fee) per shop.
    shipments: shipmentRows(shipments),
    deliveryFeeIsEstimate: shipments.some((s) => s.deliveryMetadata?.fallback),
    estimate: estimateWindow(deliveryMethod),
    paymentOptions: paymentOptions(summary.total),
  };
};

/** Every order of a checkout group, oldest first. */
const groupOrders = (order) =>
  order.checkoutGroup
    ? Order.find({ checkoutGroup: order.checkoutGroup, orderedBy: order.orderedBy }).sort({ _id: 1 })
    : Promise.resolve([order]);

/**
 * Place the selected cart lines: one order per shop, all in one transaction
 * and sharing a checkoutGroup, paid with one online charge (or each in cash).
 *
 * @param {Object} params
 * @param {Object} params.user      { _id, email, mobile, fullName }
 * @param {Object} params.input     parsed checkout input (see parseCheckoutInput),
 *                                  or the legacy shape from /api/order/create
 * @param {string} params.storedPaymentMethod  "cash" | "card" | "bank"
 * @param {boolean} params.startPayment  open the hosted checkout after commit
 * @param {string} [params.clientSideId]
 * @param {Object} [params.actor]
 * @returns {Promise<{ orders, order, checkoutGroup, totalAmount, deliveryFee, idempotent, payment }>}
 *   `order` is the first of `orders`; totals are for the whole checkout.
 * @throws {CheckoutError}
 */
const placeOrder = async ({ user, input, storedPaymentMethod, startPayment, clientSideId, actor }) => {
  const userId = user._id;

  if (clientSideId) {
    const existing = await Order.findOne({ clientSideId, orderedBy: userId });
    if (existing) return replay(existing);
  }

  // Validate and price outside the transaction (billed maps calls), then
  // re-read and re-check everything inside it.
  const preview = await selectedEntries(userId);
  assertOrderable(preview, input.deliveryMethod);

  if (storedPaymentMethod === "cash") {
    const previewTotal = summaryOf(preview, 0).total;
    const cash = paymentOptions(previewTotal).find((o) => o.method === PAY.CASH);
    if (!cash.available) throw new CheckoutError(400, cash.reason, "cash_unavailable");
  }

  const { shipments, resolvedLocation } = await priceShipments(preview, input);
  const feeByStore = new Map(shipments.map((s) => [String(s.store._id), s]));
  const checkoutGroup = uniqid("chk-");

  const session = await mongoose.startSession();
  let orderIds = [];
  let totalAmount;
  try {
    await session.withTransaction(async () => {
      orderIds = [];
      const entries = await selectedEntries(userId, session);
      assertOrderable(entries, input.deliveryMethod);

      // The fees and the cash check above were worked out for `preview`;
      // order exactly those lines or nothing, so a cart edited in another tab
      // meanwhile cannot ride on fees or a limit computed for different lines.
      if (lineSignature(entries) !== lineSignature(preview)) {
        throw new CheckoutError(400, "Your cart changed while placing the order. Review it and try again.", "cart_changed");
      }

      const groups = groupByStore(entries);
      totalAmount = money.add(summarize(entries).itemsTotal, totalFee(shipments));

      // Cash limit against the real total, every delivery fee included.
      if (storedPaymentMethod === "cash") {
        const cash = paymentOptions(totalAmount).find((o) => o.method === PAY.CASH);
        if (!cash.available) throw new CheckoutError(400, cash.reason, "cash_unavailable");
      }

      for (const [index, group] of groups.entries()) {
        const priced = feeByStore.get(String(group.store._id));
        const amount = money.add(summarize(group.entries).itemsTotal, priced.deliveryFee);
        const orderNumber = await generateOrderNumber(session);

        const order = new Order({
          orderNumber,
          checkoutGroup,
          // Unit prices snapshotted per line (see orderModel), at the chosen
          // variant's price for a variable product.
          products: group.entries.map(({ line, product, resolved }) => ({
            product: product._id,
            count: line.count,
            store: product.store._id,
            price: resolved.vendorUnitPrice,
            listedPrice: resolved.unitPrice,
            variant: resolved.variant?._id ?? null,
            options: resolved.variant?.options || [],
          })),
          paymentIntent: {
            id: uniqid(),
            method: storedPaymentMethod,
            amount,
            status: PaymentStatus.UNPAID,
            created: Date.now(),
            currency: "NGN",
          },
          ...(input.firstName && {
            customer: {
              firstName: input.firstName,
              lastName: input.lastName,
              phone: input.phone,
              additionalPhone: input.additionalPhone || undefined,
            },
          }),
          deliveryMethod: input.deliveryMethod,
          deliveryAddress: fullAddress(input),
          deliveryState: input.state || undefined,
          deliveryCity: input.city || undefined,
          ...(resolvedLocation && { deliveryLocation: resolvedLocation }),
          deliveryNotes: input.deliveryNotes || "",
          deliveryFee: priced.deliveryFee,
          deliveryMetadata: priced.deliveryMetadata,
          deliveryStatus:
            input.deliveryMethod === DeliveryMethod.DELIVERY_AGENT
              ? DeliveryStatus.PENDING_ASSIGNMENT
              : DeliveryStatus.ASSIGNED,
          orderedBy: userId,
          orderStatus: OrderStatus.PENDING,
          statusHistory: [{ status: OrderStatus.PENDING, at: new Date(), role: "system" }],
          paymentStatus: PaymentStatus.UNPAID,
          paymentMethod: storedPaymentMethod,
          // Unique: only the first order carries it (a retry finds the group).
          ...(index === 0 && clientSideId && { clientSideId }),
        });
        await order.save({ session });
        orderIds.push(order._id);
      }

      // Take the stock: guarded decrements, so a race that empties a shelf
      // aborts the whole checkout. A variant's own stock and the product's
      // total move together.
      for (const { line, product, resolved } of entries) {
        const n = line.count;
        const v = resolved.variant;
        const filter = v
          ? { _id: product._id, quantity: { $gte: n }, variants: { $elemMatch: { _id: v._id, quantity: { $gte: n } } } }
          : { _id: product._id, quantity: { $gte: n } };
        const $inc = v
          ? { quantity: -n, sold: n, "variants.$[v].quantity": -n, "variants.$[v].sold": n }
          : { quantity: -n, sold: n };
        const result = await Product.updateOne(filter, { $inc }, {
          session,
          ...(v && { arrayFilters: [{ "v._id": v._id }] }),
        });
        if (result.modifiedCount !== 1) {
          const label = variantLabel(v?.options);
          throw new CheckoutError(
            400,
            `${product.title}${label ? ` (${label})` : ""} no longer has ${n} in stock. Update your cart to continue.`,
            "insufficient_stock",
          );
        }
      }

      // Only the ordered lines leave the cart.
      const ordered = new Set(entries.map((e) => String(e.line._id)));
      const cart = await Cart.findOne({ owner: userId }).session(session);
      cart.products = cart.products.filter((l) => !ordered.has(String(l._id)));
      cart.cartTotal = money.sum(cart.products, (l) => l.price || 0);
      await cart.save({ session });
    });
  } catch (err) {
    // A concurrent retry with the same clientSideId won the unique index.
    if (err?.code === 11000 && clientSideId) {
      const existing = await Order.findOne({ clientSideId, orderedBy: userId });
      if (existing) return replay(existing);
    }
    throw err;
  } finally {
    await session.endSession();
  }

  const orders = await Order.find({ _id: { $in: orderIds } }).sort({ _id: 1 });
  const deliveryFee = totalFee(shipments);

  for (const order of orders) {
    audit.log({
      action: "order.created",
      actor,
      resource: { type: "order", id: order._id, displayName: `#${order.orderNumber}` },
      changes: {
        after: {
          checkoutGroup,
          paymentMethod: storedPaymentMethod,
          deliveryMethod: input.deliveryMethod,
          totalAmount: order.paymentIntent.amount,
          deliveryFee: order.deliveryFee,
          paymentStatus: "Unpaid",
          orderStatus: OrderStatus.PENDING,
        },
      },
    });
    notifyPlaced(order).catch((e) => console.log("Notification error:", e.message));
    publishStoreOrderEvent(order._id, ORDER_EVENT.CREATED);
  }

  // Online: open one hosted checkout for every order of the group. A failure
  // here leaves valid, unpaid orders the buyer can pay from their orders
  // (POST /api/payment/initialize) — it never undoes them.
  let payment = null;
  if (startPayment) {
    try {
      payment = { status: "started", ...(await startOrderPayment({ order: orders[0], buyer: user, actor })) };
    } catch (err) {
      if (!(err instanceof PaymentStartError)) throw err;
      payment = { status: "failed_to_start", message: err.message, retry: "POST /api/payment/initialize" };
    }
  }

  return { orders, order: orders[0], checkoutGroup, totalAmount, deliveryFee, idempotent: false, payment };
};

/** The answer to a retried checkout: the group it already placed. */
async function replay(existing) {
  const orders = await groupOrders(existing);
  return {
    orders,
    order: orders[0],
    checkoutGroup: existing.checkoutGroup ?? null,
    totalAmount: money.sum(orders, (o) => o.paymentIntent.amount),
    deliveryFee: money.sum(orders, (o) => o.deliveryFee || 0),
    idempotent: true,
    payment: null,
  };
}

async function notifyPlaced(order) {
  const { sendOrderNotification, sendDeliveryAgentNotification } = require("../controllers/notification");
  const rider = order.deliveryMethod === DeliveryMethod.DELIVERY_AGENT;
  await sendOrderNotification(
    order.orderedBy,
    "Order Created Successfully",
    `Your order #${order.orderNumber} has been created. ${rider ? "Waiting for delivery agent assignment." : "Ready for pickup."}`,
    {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      totalAmount: String(order.paymentIntent.amount),
      deliveryMethod: order.deliveryMethod,
    },
    order._id,
  );
  // An online order is not offered to riders until it is paid
  // (services/orderPaymentSettlement announces it then).
  if (rider && order.paymentMethod === "cash") {
    await sendDeliveryAgentNotification(
      "new_order_available",
      `New delivery order available: Order #${order.orderNumber}`,
      {
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        deliveryAddress: order.deliveryAddress,
        totalAmount: String(order.paymentIntent.amount),
      },
    );
  }
}

module.exports = {
  groupOrders,
  getCheckout,
  quote,
  placeOrder,
  saveProfile,
  clearProfile,
  parseCheckoutInput,
  paymentOptions,
  CheckoutError,
  PAY,
};
