/**
 * "Expected Delivery: 12 April – 14 April" — the window a buyer is shown at
 * checkout and on their orders. A rider's own estimate
 * (order.estimatedDeliveryTime) wins once set; until then it is a fixed number
 * of days from when the order was placed (appConfig.delivery.estimateDays).
 */
const appConfig = require("../config/appConfig");

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {string} deliveryMethod  "delivery_agent" | "self_delivery"
 * @param {Date|string} [placedAt=now]
 * @returns {{ from: Date, to: Date }}
 */
const estimateWindow = (deliveryMethod, placedAt = new Date()) => {
  const days =
    appConfig.delivery.estimateDays[deliveryMethod] || appConfig.delivery.estimateDays.delivery_agent;
  const start = new Date(placedAt).getTime();
  return { from: new Date(start + days.min * DAY_MS), to: new Date(start + days.max * DAY_MS) };
};

/** The window for an existing order. */
const estimateForOrder = (order) => {
  if (order.estimatedDeliveryTime) {
    const at = new Date(order.estimatedDeliveryTime);
    return { from: at, to: at };
  }
  return estimateWindow(order.deliveryMethod, order.createdAt);
};

module.exports = { estimateWindow, estimateForOrder };
