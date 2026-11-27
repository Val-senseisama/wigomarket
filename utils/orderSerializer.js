const { DeliveryMethod } = require("./constants");
const {
  STATUS,
  normalizeStatus,
  statusLabel,
  allowedTransitions,
} = require("./orderStatus");
const { ORDER_NUMBER_PREFIX } = require("./generateOrderNumber");
const money = require("./money");
const { unitListedPrice } = require("../services/commissionService");

/**
 * Display order number with a leading "#", e.g. "#WM1201".
 * Falls back to a short code derived from the Mongo _id for legacy orders
 * created before the orderNumber field existed.
 */
const formatOrderNumber = (order) => {
  if (order.orderNumber) return `#${order.orderNumber}`;
  const tail = order._id.toString().slice(-6).toUpperCase();
  return `#${ORDER_NUMBER_PREFIX}-${tail}`;
};

const deliveryTypeLabel = (deliveryMethod) =>
  deliveryMethod === DeliveryMethod.SELF_DELIVERY ? "Pick up" : "Delivery";

const itemsCount = (order) =>
  (order.products || []).reduce((sum, p) => sum + (p.count || 0), 0);

const customerName = (orderedBy) => {
  if (!orderedBy || typeof orderedBy !== "object") return null;
  if (orderedBy.fullName) return orderedBy.fullName;
  const parts = [orderedBy.firstname, orderedBy.lastname].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
};

/**
 * Status transitions the given viewer may perform on the order right now, as
 * { status, label } pairs. Empty when no role is given. Shared by the list row
 * and the detail view so the two can never disagree.
 */
const allowedActionsFor = (order, role) =>
  role
    ? allowedTransitions(order.orderStatus, role, order.deliveryMethod).map(
        (status) => ({ status, label: statusLabel(status) }),
      )
    : [];

/**
 * Flatten an order document into the row shape the dashboard table consumes.
 * The orderedBy ref must be populated (at least fullName/email/mobile) for the
 * customer column to be useful.
 *
 * @param {Object} order
 * @param {Object} [options]
 * @param {Object} [options.storeId] Seller's store. When given, itemsCount and
 *   amount cover only that store's lines (what the customer paid for them).
 * @param {string} [options.role] Viewer role (seller | admin). When given, the
 *   row carries `allowedActions` — the same list the detail endpoint returns —
 *   so the table's "Update Status" menu needs no per-row detail fetch. It is
 *   derived from fields already on the row, so it costs no extra query.
 */
const sameStore = (line, storeId) => {
  const ref = line.store ?? line.product?.store;
  const id = ref && ref._id ? ref._id : ref;
  return id != null && String(id) === String(storeId);
};

/**
 * One row of the seller dashboard's Recent Orders widget, scoped to one store:
 * `items` and `amount` cover only this store's lines (what the customer paid
 * for them), not the whole basket or the delivery fee. Used by
 * GET /api/store/orders/recent and by the live /ws/orders feed, so a pushed row
 * is always identical to a fetched one.
 *
 * orderedBy should be populated (fullName/firstname/lastname). products.product
 * only needs populating (listedPrice) for orders placed before line prices
 * were snapshotted.
 */
/**
 * One store's part of an order: units of its products, and what the customer
 * paid for them (listed price; no delivery fee, no other sellers' items).
 */
const storeShare = (order, storeId) => {
  const lines = (order.products || []).filter((line) => sameStore(line, storeId));
  return {
    items: lines.reduce((sum, line) => sum + (line.count || 0), 0),
    amount: money.sum(lines, (line) => money.multiply(unitListedPrice(line), line.count || 0)),
  };
};

const serializeStoreOrderRow = (order, storeId) => {
  const share = storeShare(order, storeId);
  return {
    id: order._id,
    orderNumber: formatOrderNumber(order),
    items: share.items,
    amount: share.amount,
    currency: order.paymentIntent?.currency || "NGN",
    orderDate: order.createdAt,
    customer: {
      id: order.orderedBy?._id || order.orderedBy || null,
      name: customerName(order.orderedBy),
    },
    status: normalizeStatus(order.orderStatus),
    statusLabel: statusLabel(order.orderStatus),
    paymentStatus: order.paymentStatus,
  };
};

const serializeOrderSummary = (order, { role, storeId } = {}) => ({
  id: order._id,
  orderNumber: formatOrderNumber(order),
  orderDate: order.createdAt,
  customer: {
    id: order.orderedBy?._id || order.orderedBy || null,
    name: customerName(order.orderedBy),
    email: order.orderedBy?.email || null,
    mobile: order.orderedBy?.mobile || null,
  },
  // For a seller (storeId given), only their own part of the order — the same
  // figures as their Recent Orders widget. Admins see the whole order.
  itemsCount: storeId ? storeShare(order, storeId).items : itemsCount(order),
  amount: storeId ? storeShare(order, storeId).amount : order.paymentIntent?.amount ?? 0,
  currency: order.paymentIntent?.currency || "NGN",
  deliveryType: deliveryTypeLabel(order.deliveryMethod),
  // Canonical lifecycle token (e.g. "pickUpReady") plus a display label.
  status: normalizeStatus(order.orderStatus),
  statusLabel: statusLabel(order.orderStatus),
  allowedActions: allowedActionsFor(order, role),
  // Raw fields kept so the frontend can drive detail views / overrides.
  raw: {
    orderStatus: order.orderStatus,
    deliveryStatus: order.deliveryStatus,
    paymentStatus: order.paymentStatus,
    deliveryMethod: order.deliveryMethod,
  },
});

const firstImage = (images) => {
  const img = Array.isArray(images) ? images[0] : null;
  if (!img) return null;
  return typeof img === "string" ? img : img.url || img.secure_url || null;
};

// What the customer paid per unit: the price snapshotted on the order line,
// else (orders placed before snapshots) the product's current listedPrice,
// then price. Subtotal is unit × quantity.
const unitPrice = (line, product) =>
  line.listedPrice ?? product?.listedPrice ?? line.price ?? product?.price ?? 0;

const serializeLineItem = (line) => {
  const product = line.product && typeof line.product === "object" ? line.product : null;
  const unit = unitPrice(line, product);
  const quantity = line.count || 0;
  return {
    productId: product?._id || line.product || null,
    title: product?.title || "Unknown product",
    image: firstImage(product?.images),
    // The version to pack, for a product with versions: "L | Brown".
    options: line.options || [],
    variant: (line.options || []).map((o) => o.value).join(" | ") || null,
    quantity,
    unitPrice: unit,
    subtotal: money.multiply(unit, quantity),
  };
};

// Ordered timeline steps. inTransit only applies to delivery_agent orders.
const TIMELINE_STEPS = [
  { status: STATUS.PENDING, label: "Order received" },
  { status: STATUS.CONFIRMED, label: "Order confirmed" },
  { status: STATUS.PREPARING, label: "Preparing for Delivery" },
  { status: STATUS.PICKUP_READY, label: "Ready for Pickup" },
  { status: STATUS.IN_TRANSIT, label: "Out for Delivery", deliveryMethodOnly: DeliveryMethod.DELIVERY_AGENT },
  { status: STATUS.DELIVERED, label: "Delivered" },
];

const PROGRESS_ORDER = [
  STATUS.PENDING,
  STATUS.CONFIRMED,
  STATUS.PREPARING,
  STATUS.PICKUP_READY,
  STATUS.IN_TRANSIT,
  STATUS.DELIVERED,
];

/**
 * Build the order timeline. A step is "completed" if the order has reached that
 * stage; timestamps come from statusHistory when available.
 */
const buildTimeline = (order) => {
  const history = order.statusHistory || [];
  const timeAt = (status) => {
    const entry = history.find((h) => h.status === status);
    if (entry) return entry.at;
    // Fallbacks for legacy orders without a recorded history.
    if (status === STATUS.PENDING) return order.createdAt;
    if (status === STATUS.DELIVERED) {
      return order.deliveryMetadata?.deliveredAt || order.actualDeliveryTime || null;
    }
    return null;
  };

  const current = normalizeStatus(order.orderStatus);
  const currentIdx = PROGRESS_ORDER.indexOf(current);
  const cancelled = current === STATUS.CANCELLED;

  const steps = TIMELINE_STEPS.filter(
    (s) => !s.deliveryMethodOnly || s.deliveryMethodOnly === order.deliveryMethod,
  ).map((s) => ({
    status: s.status,
    label: s.label,
    completed: !cancelled && currentIdx >= PROGRESS_ORDER.indexOf(s.status),
    at: timeAt(s.status),
  }));

  if (cancelled) {
    steps.push({
      status: STATUS.CANCELLED,
      label: "Cancelled",
      completed: true,
      at: timeAt(STATUS.CANCELLED),
    });
  }

  return steps;
};

// Seller payout for the order. Derived: released only once delivered & paid.
const derivePayoutStatus = (order) => {
  if (order.paymentStatus !== "Paid") return "Unpaid";
  return normalizeStatus(order.orderStatus) === STATUS.DELIVERED
    ? "Released"
    : "Awaiting";
};

/**
 * Full order detail for the order-details screen. Requires populated
 * products.product, orderedBy and deliveryAgent.
 *
 * @param {Object} order
 * @param {Object} [options]
 * @param {string} [options.role] Viewer role (seller | rider | admin). When given,
 *   the response includes `allowedActions` — the status transitions this viewer
 *   may perform on the order right now, so the UI can render exactly the valid
 *   action buttons instead of hardcoding them.
 */
const serializeOrderDetail = (order, { role } = {}) => {
  const items = (order.products || []).map(serializeLineItem);
  const itemsTotal = items.reduce((sum, i) => sum + i.subtotal, 0);
  const deliveryFee = order.deliveryFee || 0;
  const rider =
    order.deliveryAgent && typeof order.deliveryAgent === "object"
      ? {
          id: order.deliveryAgent._id,
          name: customerName(order.deliveryAgent),
          mobile: order.deliveryAgent.mobile || null,
        }
      : null;

  // Next statuses this viewer can move the order to (empty when no role given).
  const allowedActions = allowedActionsFor(order, role);

  return {
    id: order._id,
    orderNumber: formatOrderNumber(order),
    orderDate: order.createdAt,
    status: normalizeStatus(order.orderStatus),
    statusLabel: statusLabel(order.orderStatus),
    allowedActions,

    buyer: {
      id: order.orderedBy?._id || order.orderedBy || null,
      name: customerName(order.orderedBy),
      mobile: order.orderedBy?.mobile || null,
      email: order.orderedBy?.email || null,
    },
    // Who receives it, from checkout (null for legacy orders) — call this
    // number about the delivery.
    recipient: order.customer?.firstName
      ? {
          name: [order.customer.firstName, order.customer.lastName].filter(Boolean).join(" "),
          phone: order.customer.phone || null,
          additionalPhone: order.customer.additionalPhone || null,
        }
      : null,

    delivery: {
      type: deliveryTypeLabel(order.deliveryMethod),
      method: order.deliveryMethod,
      address: order.deliveryAddress || order.deliveryLocation?.formattedAddress || null,
      preferredTime: null, // not currently captured at order time
      estimatedDeliveryTime: order.estimatedDeliveryTime || null,
      deliveryStatus: order.deliveryStatus,
      rider,
    },

    items,
    summary: {
      itemsTotal,
      deliveryFee,
      total: order.paymentIntent?.amount ?? itemsTotal + deliveryFee,
      currency: order.paymentIntent?.currency || "NGN",
    },

    payment: {
      method: order.paymentMethod || order.paymentIntent?.method || null,
      status: order.paymentStatus,
      transactionId: order.paymentIntent?.id || null,
      payoutStatus: derivePayoutStatus(order),
    },

    timeline: buildTimeline(order),
    buyerNote: order.deliveryNotes || null,
  };
};

const customerPhone = (orderedBy) =>
  (orderedBy && typeof orderedBy === "object" && orderedBy.mobile) || null;

/**
 * Unpack a GeoJSON point into { lat, lng }. Coordinates are stored as
 * [longitude, latitude], and the pair is all-or-nothing: anything that isn't
 * exactly two numbers yields two nulls rather than a half-populated point a
 * client might hand to a directions API. Mirrors the `length === 2` guard
 * getOrderCoords uses on the tracking path.
 */
const pointToLatLng = (geo) => {
  const coords = geo?.coordinates;
  if (!Array.isArray(coords) || coords.length !== 2) return { lat: null, lng: null };
  const [lng, lat] = coords;
  if (typeof lat !== "number" || typeof lng !== "number") {
    return { lat: null, lng: null };
  }
  return { lat, lng };
};

/**
 * Build the list of pickup locations for an order. A rider order is usually a
 * single store, but multi-store orders are supported: stores are de-duplicated
 * by id. Requires products.store to be populated (name, address, mobile).
 */
const buildPickups = (order) => {
  const seen = new Map();
  for (const line of order.products || []) {
    const store = line.store && typeof line.store === "object" ? line.store : null;
    if (!store || !store._id) continue;
    const id = store._id.toString();
    if (seen.has(id)) continue;
    const { lat, lng } = pointToLatLng(store.location);
    seen.set(id, {
      id: store._id,
      store: store.name || null,
      address: store.address || store.location?.formattedAddress || null,
      lat,
      lng,
      mobile: store.mobile || null,
    });
  }
  return Array.from(seen.values());
};

/**
 * Build the dropoff location for an order — the destination half of the rider's
 * route, mirroring the shape of a pickup entry so the map layer can treat both
 * legs identically.
 *
 * `lat`/`lng` come from the order's GeoJSON deliveryLocation, which stores
 * coordinates as [longitude, latitude]. They are null when the order was
 * created from a typed address that was never geocoded (the buyer passed
 * neither lat/lng nor a Places placeId); the rider client must fall back to
 * address-only display in that case rather than assuming a routable point.
 *
 * `mobile` is the buyer's phone — who the rider calls on arrival.
 */
const buildDropoff = (order) => {
  const { lat, lng } = pointToLatLng(order.deliveryLocation);
  return {
    address:
      order.deliveryAddress || order.deliveryLocation?.formattedAddress || null,
    mobile: customerPhone(order.orderedBy),
    lat,
    lng,
  };
};

/**
 * Rider-facing order shape for the delivery-agent app (available pool,
 * my-deliveries tabs, take/select responses). Requires populated
 * products.product (title, listedPrice, images, brand), products.store
 * (name, address, mobile) and orderedBy (firstname, lastname, fullName,
 * email, mobile).
 */
const serializeDeliveryOrder = (order) => {
  const products = (order.products || []).map((line) => {
    const item = serializeLineItem(line);
    const store = line.store && typeof line.store === "object" ? line.store : null;
    return {
      productId: item.productId,
      name: item.title,
      quantity: item.quantity,
      price: item.unitPrice,
      subtotal: item.subtotal,
      image: item.image,
      store: store?.name || null,
    };
  });
  const itemsTotal = products.reduce((sum, p) => sum + p.subtotal, 0);
  const pickups = buildPickups(order);
  const deliveryFee = order.deliveryFee || 0;

  return {
    // _id is the Mongo id; orderNumber (e.g. "#WM1201") is the human-facing
    // Order ID shown in the UI.
    orderId: order._id,
    orderNumber: formatOrderNumber(order),
    createdAt: order.createdAt, // drives the "2 hours ago" label
    customer: {
      id: order.orderedBy?._id || order.orderedBy || null,
      name: customerName(order.orderedBy),
      phone: customerPhone(order.orderedBy),
      email: order.orderedBy?.email || null,
    },
    // pickup = primary store (most orders are single-store); pickups lists all
    // distinct stores for multi-store orders.
    pickup: pickups[0] || null,
    pickups,
    // dropoff mirrors a pickup entry: { address, mobile, lat, lng }. lat/lng
    // may be null for orders saved without geocoding — see buildDropoff.
    dropoff: buildDropoff(order),
    products,
    // itemsCount = number of items in the order (sum of quantities) — the
    // "Items" column. The three money fields are distinct:
    //   itemsTotal → subtotal of the items (unit × qty)
    //   deliveryFee → the rider's delivery fee
    //   total      → total order value the customer paid (items + fee)
    itemsCount: itemsCount(order),
    itemsTotal,
    deliveryFee,
    total: order.paymentIntent?.amount ?? itemsTotal + deliveryFee,
    currency: order.paymentIntent?.currency || "NGN",
    deliveryMethod: order.deliveryMethod,
    deliveryStatus: order.deliveryStatus,
    orderStatus: order.orderStatus,
    estimatedDeliveryTime: order.estimatedDeliveryTime || null,
    deliveryNotes: order.deliveryNotes || null,
  };
};

const serializeDeliveryOrderList = (orders) =>
  (orders || []).map(serializeDeliveryOrder);

module.exports = {
  serializeOrderSummary,
  serializeOrderDetail,
  serializeDeliveryOrder,
  serializeDeliveryOrderList,
  itemsCount,
  formatOrderNumber,
  serializeStoreOrderRow,
};
