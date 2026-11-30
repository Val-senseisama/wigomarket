/**
 * The buyer's side of their orders:
 *
 *   GET  /api/order/my-orders                  "Your Orders" list
 *   GET  /api/order/awaiting-confirmation      orders behind the sticky
 *                                              "Have you received your order?" prompt
 *   GET  /api/order/{id}/track                 Track Order: product, seller,
 *                                              expected delivery, status timeline
 *   POST /api/order/{id}/delivery-response     the prompt's two buttons
 *
 * One order shape (serializeBuyerOrder) is used by all of them, and by the
 * response of POST /api/checkout/place-order.
 */
const mongoose = require("mongoose");
const Order = require("../models/orderModel");
const Product = require("../models/productModel");
const ProductReview = require("../models/productReviewModel");
const SupportRequest = require("../models/supportRequestModel");
const User = require("../models/userModel");
const money = require("../utils/money");
const audit = require("./auditService");
const { notifyAdmins } = require("./alertService");
const { customerConfirmDelivery } = require("./dispatchEarningsService");
const { STATUS, normalizeStatus } = require("../utils/orderStatus");
const { findVariant, variantLabel } = require("../utils/productVariants");
const { estimateForOrder } = require("../utils/deliveryEstimate");
const { PaymentStatus, DeliveryMethod, DeliveryStatus } = require("../utils/constants");
const { ROLE } = require("../utils/orderStatus");
const { cancelUnpaidOrder, unpaidExpiresAt, OrderCancelError } = require("./orderExpiryService");

class BuyerOrderError extends Error {
  constructor(statusCode, message, code) {
    super(message);
    this.statusCode = statusCode;
    if (code) this.code = code;
  }
}

const PAID = [PaymentStatus.PAID, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED];
const idOf = (ref) => (ref && ref._id ? ref._id : ref) ?? null;
const firstImage = (images) => {
  const img = Array.isArray(images) ? images[0] : null;
  return !img ? null : typeof img === "string" ? img : img.url || img.secure_url || null;
};

/** "online" or "cash" — how the buyer chose to pay. */
const payMethodOf = (order) => (order.paymentMethod === "cash" ? "cash" : "online");

const isPaid = (order) => PAID.includes(order.paymentStatus);

/** Unpaid online order the buyer can still pay for. */
const canPay = (order) =>
  payMethodOf(order) === "online" &&
  !isPaid(order) &&
  normalizeStatus(order.orderStatus) === STATUS.PENDING;

/**
 * The buyer may cancel until the seller confirms — unless it is paid online:
 * that money is with the seller, so it comes back through a refund request.
 */
const canCancel = (order) =>
  normalizeStatus(order.orderStatus) === STATUS.PENDING &&
  (payMethodOf(order) === "cash" || !isPaid(order));

/** When the delivery was completed, or null. */
const deliveredAtOf = (order) => {
  if (normalizeStatus(order.orderStatus) !== STATUS.DELIVERED) return null;
  const h = [...(order.statusHistory || [])].reverse().find((e) => e.status === STATUS.DELIVERED);
  return order.actualDeliveryTime || order.deliveryMetadata?.deliveredAt || h?.at || order.updatedAt;
};

/**
 * The rider marked it delivered and the buyer has not answered — the sticky
 * prompt. A "Not yet" silences it until the rider confirms again.
 */
const awaitsBuyerConfirmation = (order) => {
  const c = order.deliveryConfirmation || {};
  const status = normalizeStatus(order.orderStatus);
  if (!c.agentConfirmed || c.customerConfirmed) return false;
  if (status === STATUS.DELIVERED || status === STATUS.CANCELLED) return false;
  if (order.deliveryStatus === DeliveryStatus.DELIVERED) return false;
  if (c.customerDisputedAt && (!c.agentConfirmedAt || c.customerDisputedAt >= c.agentConfirmedAt)) return false;
  return true;
};

/** Mongo filter matching awaitsBuyerConfirmation (before the dispute check). */
const AWAITING_FILTER = {
  "deliveryConfirmation.agentConfirmed": true,
  "deliveryConfirmation.customerConfirmed": { $ne: true },
  orderStatus: { $nin: [STATUS.DELIVERED, STATUS.CANCELLED] },
  deliveryStatus: { $ne: DeliveryStatus.DELIVERED },
};

/** The buyer-facing status pill. */
const buyerStatus = (order) => {
  const s = normalizeStatus(order.orderStatus);
  const pickup = order.deliveryMethod === DeliveryMethod.SELF_DELIVERY;
  switch (s) {
    case STATUS.PENDING:
      return canPay(order)
        ? { stage: "awaiting_payment", label: "Awaiting Payment" }
        : { stage: "placed", label: "Order Placed" };
    case STATUS.CONFIRMED:
    case STATUS.PREPARING:
      return { stage: "processing", label: "Processing" };
    case STATUS.PICKUP_READY:
      return pickup
        ? { stage: "ready_for_pickup", label: "Ready for Pick-up" }
        : { stage: "awaiting_rider", label: "Awaiting Rider" };
    case STATUS.IN_TRANSIT:
      return { stage: "on_delivery", label: "On Delivery" };
    case STATUS.DELIVERED:
      return { stage: "delivered", label: "Delivered" };
    case STATUS.CANCELLED:
      return { stage: "cancelled", label: "Cancelled" };
    default:
      return { stage: s, label: s };
  }
};

/**
 * Load what the rows need beyond the order itself: products (title, images,
 * variant images) and which products this buyer has already reviewed.
 */
const loadContext = async (orders, userId) => {
  const productIds = [
    ...new Set(orders.flatMap((o) => (o.products || []).map((l) => String(idOf(l.product))))),
  ];
  const storeIds = [
    ...new Set(orders.flatMap((o) => (o.products || []).map((l) => String(idOf(l.store))))),
  ];
  const [products, reviews, stores] = await Promise.all([
    Product.find({ _id: { $in: productIds } }, "title images productType variants._id variants.image variants.options").lean(),
    ProductReview.find({ user: userId, product: { $in: productIds } }, "product").lean(),
    mongoose.model("Store").find({ _id: { $in: storeIds } }, "name image").lean(),
  ]);
  return {
    products: new Map(products.map((p) => [String(p._id), p])),
    reviewed: new Set(reviews.map((r) => String(r.product))),
    stores: new Map(stores.map((s) => [String(s._id), s])),
  };
};

const serializeWith = (order, ctx) => {
  const status = buyerStatus(order);
  const normalized = normalizeStatus(order.orderStatus);
  const delivered = normalized === STATUS.DELIVERED;
  const finished = delivered || normalized === STATUS.CANCELLED;

  const items = (order.products || []).map((line) => {
    const productId = String(idOf(line.product));
    const product = ctx.products.get(productId);
    const options = line.options || [];
    const variant = product && options.length ? findVariant(product, { variantId: line.variant, options }) : null;
    const store = ctx.stores.get(String(idOf(line.store)));
    const unitPrice = line.listedPrice ?? 0;
    return {
      lineId: line._id,
      productId,
      title: product?.title ?? "Deleted product",
      image: variant?.image || firstImage(product?.images),
      variant: options.length ? { options, label: variantLabel(options) } : null,
      count: line.count,
      unitPrice,
      lineTotal: money.multiply(unitPrice, line.count),
      store: { id: idOf(line.store), name: store?.name ?? null },
      isRated: ctx.reviewed.has(productId),
      canRate: delivered && Boolean(product) && !ctx.reviewed.has(productId),
    };
  });

  const itemsTotal = money.sum(items, (i) => i.lineTotal);
  const awaiting = awaitsBuyerConfirmation(order);

  return {
    id: order._id,
    orderNumber: order.orderNumber || null,
    // Orders placed in one checkout (one per shop) share this; they were paid together.
    checkoutGroup: order.checkoutGroup || null,
    placedAt: order.createdAt,
    status: normalized,
    stage: status.stage,
    statusLabel: status.label,
    deliveryMethod: order.deliveryMethod,
    deliveryMethodLabel:
      order.deliveryMethod === DeliveryMethod.SELF_DELIVERY ? "Self Delivery" : "WiGo Rider",
    paymentMethod: payMethodOf(order),
    paymentMethodLabel: payMethodOf(order) === "cash" ? "Cash on Delivery" : "Pay online",
    paymentStatus: order.paymentStatus,
    isPaid: isPaid(order),
    canPay: canPay(order),
    // Unpaid online orders are cancelled at this time if still unpaid.
    payBy: canPay(order) ? unpaidExpiresAt(order) : null,
    canCancel: canCancel(order),
    expectedDelivery: finished ? null : estimateForOrder(order),
    deliveredAt: deliveredAtOf(order),
    customer: order.customer?.firstName
      ? {
          firstName: order.customer.firstName,
          lastName: order.customer.lastName,
          phone: order.customer.phone,
          additionalPhone: order.customer.additionalPhone || null,
        }
      : null,
    deliveryAddress: order.deliveryAddress,
    items,
    itemCount: items.reduce((n, i) => n + i.count, 0),
    totals: {
      itemsTotal,
      deliveryFee: order.deliveryFee || 0,
      total: order.paymentIntent?.amount ?? money.add(itemsTotal, order.deliveryFee || 0),
      currency: "NGN",
    },
    canTrack: !finished,
    awaitingYourConfirmation: awaiting,
    // "Yes, order received" stays possible after a "Not yet", until delivered.
    canConfirmReceipt:
      awaiting || Boolean(order.deliveryConfirmation?.agentConfirmed && !order.deliveryConfirmation?.customerConfirmed && !finished),
  };
};

/** One order in the buyer shape. */
const serializeBuyerOrder = async (order, userId) => {
  const ctx = await loadContext([order], userId);
  return serializeWith(order, ctx);
};

const STATUS_FILTERS = {
  ongoing: { orderStatus: { $nin: [STATUS.DELIVERED, STATUS.CANCELLED] } },
  delivered: { orderStatus: STATUS.DELIVERED },
  cancelled: { orderStatus: STATUS.CANCELLED },
  all: {},
};

/**
 * "Your Orders", newest first.
 * @param {Object} q  { status: ongoing|delivered|cancelled|all, page, limit }
 */
const listBuyerOrders = async (userId, q = {}) => {
  const statusKey = STATUS_FILTERS[q.status] ? q.status : "all";
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(q.limit, 10) || 10));
  const filter = { orderedBy: userId, ...STATUS_FILTERS[statusKey] };

  const [orders, total, awaiting] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Order.countDocuments(filter),
    awaitingConfirmation(userId),
  ]);
  const ctx = await loadContext(orders, userId);
  return {
    orders: orders.map((o) => serializeWith(o, ctx)),
    // Show the sticky prompt for these, whatever page is open.
    awaitingConfirmation: awaiting,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    filter: statusKey,
  };
};

/** Orders behind the "Have you received your order?" prompt, oldest first. */
const awaitingConfirmation = async (userId) => {
  const orders = (await Order.find({ orderedBy: userId, ...AWAITING_FILTER }).sort({ "deliveryConfirmation.agentConfirmedAt": 1 }).lean())
    .filter(awaitsBuyerConfirmation);
  if (!orders.length) return [];
  const ctx = await loadContext(orders, userId);
  return orders.map((o) => ({
    ...serializeWith(o, ctx),
    riderConfirmedAt: o.deliveryConfirmation.agentConfirmedAt || null,
  }));
};

const loadOwnOrder = async (orderId, userId) => {
  if (!mongoose.isValidObjectId(orderId)) throw new BuyerOrderError(400, "Invalid order id");
  const order = await Order.findOne({ _id: orderId, orderedBy: userId })
    .populate("deliveryAgent", "fullName firstname lastname mobile image modeOfTransport")
    .lean();
  if (!order) throw new BuyerOrderError(404, "Order not found");
  return order;
};

const lastAt = (order, ...statuses) =>
  [...(order.statusHistory || [])].reverse().find((h) => statuses.includes(h.status))?.at || null;

/** The Order Status Timeline. */
const timelineOf = (order) => {
  const s = normalizeStatus(order.orderStatus);
  const pickup = order.deliveryMethod === DeliveryMethod.SELF_DELIVERY;
  const cash = payMethodOf(order) === "cash";
  const RANK = {
    [STATUS.PENDING]: 0,
    [STATUS.CONFIRMED]: 1,
    [STATUS.PREPARING]: 1,
    [STATUS.PICKUP_READY]: 2,
    [STATUS.IN_TRANSIT]: 2,
    [STATUS.DELIVERED]: 3,
  };

  const steps = [
    {
      key: "placed",
      title: "Order Placed",
      description: canPay(order)
        ? "We've received your order. Complete payment so the seller can confirm it."
        : "We've received your order, kindly wait for confirmation.",
      at: order.createdAt,
    },
    {
      key: "confirmed",
      title: "Order Confirmed",
      description: cash
        ? "Your order has been received. The seller has been notified."
        : "Your order has been received. The seller has been notified and your payment is securely held.",
      at: lastAt(order, STATUS.CONFIRMED, STATUS.PREPARING),
    },
    pickup
      ? {
          key: "ready",
          title: "Ready for Pick-up",
          description: "Your order is ready. Collect it from the seller's shop.",
          at: lastAt(order, STATUS.PICKUP_READY),
        }
      : {
          key: "out_for_delivery",
          title: "Out For Delivery",
          description:
            s === STATUS.IN_TRANSIT || s === STATUS.DELIVERED
              ? "Your order is on its way to you."
              : "Pending pickup and dispatch by the courier.",
          at: lastAt(order, STATUS.IN_TRANSIT, STATUS.PICKUP_READY),
        },
    {
      key: "delivered",
      title: pickup ? "Picked Up" : "Delivered",
      description: null,
      at: deliveredAtOf(order),
    },
  ];

  if (s === STATUS.CANCELLED) {
    const reached = (order.statusHistory || [])
      .filter((h) => h.status !== STATUS.CANCELLED)
      .reduce((r, h) => Math.max(r, RANK[normalizeStatus(h.status)] ?? 0), 0);
    const kept = steps.slice(0, reached + 1).map((st, i) => ({ ...st, completed: true, current: false, at: st.at || (i === 0 ? order.createdAt : null) }));
    return [
      ...kept,
      { key: "cancelled", title: "Cancelled", description: "This order was cancelled.", at: lastAt(order, STATUS.CANCELLED) || order.updatedAt, completed: true, current: true },
    ];
  }

  const rank = RANK[s] ?? 0;
  return steps.map((st, i) => ({
    ...st,
    completed: i <= rank,
    current: i === rank,
    at: i <= rank ? st.at : null,
    description: i <= rank ? st.description : null,
  }));
};

/** GET /api/order/{id}/track */
const trackOrder = async (orderId, userId) => {
  const order = await loadOwnOrder(orderId, userId);
  const data = await serializeBuyerOrder(order, userId);
  const agent = order.deliveryAgent;
  const showRider = agent && [STATUS.PICKUP_READY, STATUS.IN_TRANSIT].includes(normalizeStatus(order.orderStatus));
  return {
    ...data,
    sellers: [...new Map(data.items.map((i) => [String(i.store.id), i.store])).values()],
    timeline: timelineOf(order),
    rider: showRider
      ? {
          name: agent.fullName || [agent.firstname, agent.lastname].filter(Boolean).join(" ") || null,
          phone: agent.mobile || null,
          image: agent.image || null,
          vehicle: agent.modeOfTransport || null,
        }
      : null,
  };
};

/**
 * The prompt's answer.
 *   received: true  → the buyer's delivery confirmation (completes the
 *                     delivery once the rider has confirmed too).
 *   received: false → recorded, support is alerted with a support request the
 *                     buyer can follow; the prompt goes away until the rider
 *                     confirms again. The buyer can still confirm later.
 */
const respondToDelivery = async ({ orderId, userId, received, note, actorContext }) => {
  const order = await loadOwnOrder(orderId, userId);
  const status = normalizeStatus(order.orderStatus);
  if (status === STATUS.CANCELLED) throw new BuyerOrderError(409, "This order was cancelled");
  if (status === STATUS.DELIVERED || order.deliveryStatus === DeliveryStatus.DELIVERED) {
    throw new BuyerOrderError(409, "This order is already marked as delivered");
  }

  if (received) {
    const result = await customerConfirmDelivery(orderId, userId, actorContext);
    const fresh = await Order.findById(orderId).lean();
    return {
      received: true,
      delivered: normalizeStatus(fresh.orderStatus) === STATUS.DELIVERED,
      result: { credited: Boolean(result.credited), reason: result.reason || null },
      order: await serializeBuyerOrder(fresh, userId),
    };
  }

  if (!order.deliveryConfirmation?.agentConfirmed) {
    throw new BuyerOrderError(409, "The rider has not marked this order as delivered yet");
  }

  const buyer = await User.findById(userId).select("fullName firstname lastname email mobile").lean();
  const [first, ...rest] = String(buyer?.fullName || "").split(/\s+/);
  const cleanNote = typeof note === "string" ? note.trim().slice(0, 1000) : "";
  const { generateReference } = require("../controllers/support/createSupportRequest");
  const reference = generateReference();

  await SupportRequest.create({
    reference,
    firstName: order.customer?.firstName || buyer?.firstname || first || "Customer",
    lastName: order.customer?.lastName || buyer?.lastname || rest.join(" ") || "-",
    email: buyer?.email || "unknown@wigomarket.invalid",
    phone: order.customer?.phone || buyer?.mobile || "-",
    message: `Order #${order.orderNumber || order._id}: the rider marked it delivered but the buyer says it has not been received.${
      cleanNote ? ` Buyer's note: ${cleanNote}` : ""
    }`.slice(0, 2000),
    user: userId,
  });

  await Order.updateOne(
    { _id: order._id },
    {
      $set: {
        "deliveryConfirmation.customerDisputedAt": new Date(),
        "deliveryConfirmation.customerDisputeNote": cleanNote || undefined,
        "deliveryConfirmation.supportReference": reference,
      },
    },
  );

  audit.log({
    action: "delivery.customer_disputed",
    actor: { userId, role: "buyer", ...actorContext },
    resource: { type: "order", id: order._id, displayName: `#${order.orderNumber}` },
    metadata: { supportReference: reference, note: cleanNote || null },
  });
  notifyAdmins(
    "Buyer says order not received",
    `Order #${order.orderNumber || order._id} was marked delivered by the rider, but the buyer answered "Not yet". Support request ${reference}.`,
    { orderId: String(order._id), supportReference: reference },
  ).catch(() => {});

  const fresh = await Order.findById(orderId).lean();
  return {
    received: false,
    delivered: false,
    supportReference: reference,
    message: "Thanks for letting us know. Our support team will follow up with you and the rider.",
    order: await serializeBuyerOrder(fresh, userId),
  };
};

/**
 * The buyer cancels their order (POST /api/order/:id/cancel). Its stock goes
 * back on the shelf. A paid online order cannot be cancelled here — 409
 * `paid_use_refund`, request a refund instead.
 */
const cancelOrder = async ({ orderId, userId, reason, actorContext }) => {
  const order = await loadOwnOrder(orderId, userId);
  const status = normalizeStatus(order.orderStatus);
  if (status === STATUS.CANCELLED) throw new BuyerOrderError(409, "This order is already cancelled", "already_cancelled");
  if (status !== STATUS.PENDING) {
    throw new BuyerOrderError(409, "The seller has already accepted this order, so it can no longer be cancelled", "already_accepted");
  }
  if (payMethodOf(order) === "online" && isPaid(order)) {
    throw new BuyerOrderError(
      409,
      "This order is paid. Request a refund instead (POST /api/order/:id/refund-requests).",
      "paid_use_refund",
    );
  }

  const user = await User.findById(userId).select("email role activeRole").lean();
  const actor = {
    userId,
    email: user?.email,
    role: user?.activeRole || "buyer",
    ...(actorContext || {}),
  };

  let outcome;
  try {
    outcome = await cancelUnpaidOrder({
      orderId: order._id,
      role: ROLE.BUYER,
      actor,
      reason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 500) : "cancelled_by_buyer",
      match: { orderedBy: userId },
    });
  } catch (err) {
    if (err instanceof OrderCancelError) throw new BuyerOrderError(err.statusCode, err.message, err.code);
    if (err?.name === "SettlementError") {
      throw new BuyerOrderError(409, "There is a problem with this order's payment. Our team has been alerted.", "payment_problem");
    }
    throw err;
  }

  const fresh = await Order.findById(order._id).lean();
  if (outcome.result === "paid") {
    throw Object.assign(
      new BuyerOrderError(409, "Your payment for this order went through, so it can no longer be cancelled here. Request a refund instead.", "paid_use_refund"),
      { order: await serializeBuyerOrder(fresh, userId) },
    );
  }
  if (outcome.result === "skipped") {
    throw new BuyerOrderError(409, "This order can no longer be cancelled", "not_cancellable");
  }
  return serializeBuyerOrder(fresh, userId);
};

module.exports = {
  cancelOrder,
  serializeBuyerOrder,
  listBuyerOrders,
  awaitingConfirmation,
  trackOrder,
  respondToDelivery,
  awaitsBuyerConfirmation,
  BuyerOrderError,
};
