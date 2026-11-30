jest.mock("../services/alertService", () => ({ notifyAdmins: jest.fn().mockResolvedValue() }));
jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));

const request = require("supertest");
const app = require("../app");
const Order = require("../models/orderModel");
const Product = require("../models/productModel");
const Store = require("../models/storeModel");
const monnify = require("../services/payments/monnifyProvider");
const { notifyAdmins } = require("../services/alertService");
const { settleOrderPayment, SettlementError } = require("../services/orderPaymentSettlement");
const { expireUnpaidOrders } = require("../services/orderExpiryService");
const { transitionOrder } = require("../services/orderTransitionService");
const { createTestUser, createTestSeller, createTestProduct } = require("./helpers");

const MIN = 60 * 1000;
let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;

afterEach(() => jest.restoreAllMocks());

/**
 * An order as checkout leaves it: stock already taken. `age` backdates it.
 */
const placeOrder = async ({
  buyer,
  product,
  count = 2,
  paymentMethod = "card",
  paymentStatus = "Unpaid",
  orderStatus = "pending",
  age = 0,
  checkoutAge = null,
}) => {
  await Product.updateOne({ _id: product._id }, { $inc: { quantity: -count, sold: count } });
  const ref = `pi-${uniq()}`;
  const order = await Order.create({
    orderedBy: buyer._id,
    products: [{ product: product._id, count, store: product.store, price: 800, listedPrice: 1000 }],
    paymentMethod,
    paymentStatus,
    orderStatus,
    deliveryMethod: "self_delivery",
    deliveryAddress: "1 Test Street",
    paymentIntent: {
      id: ref,
      amount: 1000 * count,
      currency: "NGN",
      method: paymentMethod,
      ...(checkoutAge !== null && {
        provider: "monnify",
        reference: ref,
        references: [ref],
        initializedAt: new Date(Date.now() - checkoutAge),
      }),
    },
  });
  // Bypass timestamps to backdate.
  await Order.collection.updateOne({ _id: order._id }, { $set: { createdAt: new Date(Date.now() - age) } });
  return Order.findById(order._id);
};

const fixture = async (quantity = 10) => {
  const { user: buyer, token } = await createTestUser();
  const { store } = await createTestSeller();
  await Store.updateOne({ _id: store._id }, { status: "active" });
  const product = await createTestProduct(store._id, { title: `Rice ${uniq()}`, slug: `rice-${uniq()}`, quantity, price: 800, listedPrice: 1000 });
  return { buyer, token, store, product };
};

const stockOf = async (product) => (await Product.findById(product._id)).quantity;

describe("expiring unpaid online orders", () => {
  it("cancels an unpaid card order after the TTL and puts its stock back", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product, age: 61 * MIN });
    expect(await stockOf(product)).toBe(8);

    const tally = await expireUnpaidOrders();
    expect(tally.cancelled).toBe(1);

    const fresh = await Order.findById(order._id);
    expect(fresh.orderStatus).toBe("cancelled");
    expect(fresh.paymentStatus).toBe("Failed");
    expect(fresh.processingLock).toBe(false);
    expect(fresh.statusHistory.at(-1)).toMatchObject({ status: "cancelled", role: "system" });
    expect(await stockOf(product)).toBe(10);
  });

  it("leaves recent, cash and paid orders alone", async () => {
    const { buyer, product } = await fixture();
    const recent = await placeOrder({ buyer, product, age: 30 * MIN });
    const cash = await placeOrder({ buyer, product, paymentMethod: "cash", age: 5 * 60 * MIN });
    const paid = await placeOrder({ buyer, product, paymentStatus: "Paid", age: 5 * 60 * MIN });

    await expireUnpaidOrders();
    for (const o of [recent, cash, paid]) {
      expect((await Order.findById(o._id)).orderStatus).toBe("pending");
    }
  });

  it("gives a checkout opened near the deadline its grace period, then asks the provider", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product, age: 70 * MIN, checkoutAge: 10 * MIN });
    const verify = jest.spyOn(monnify, "verifyCharge").mockResolvedValue({ status: "pending", reference: order.paymentIntent.reference });

    await expireUnpaidOrders();
    expect((await Order.findById(order._id)).orderStatus).toBe("pending");
    expect(verify).not.toHaveBeenCalled();

    await Order.updateOne({ _id: order._id }, { "paymentIntent.initializedAt": new Date(Date.now() - 31 * MIN) });
    await expireUnpaidOrders();
    expect(verify).toHaveBeenCalled();
    expect((await Order.findById(order._id)).orderStatus).toBe("cancelled");
  });

  it("settles instead of cancelling when the provider says it was paid", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product, age: 2 * 60 * MIN, checkoutAge: 2 * 60 * MIN });
    jest.spyOn(monnify, "verifyCharge").mockResolvedValue({
      status: "succeeded",
      reference: order.paymentIntent.reference,
      providerTransactionId: `MNFY|${uniq()}`,
      amount: 2000,
      currency: "NGN",
    });

    const tally = await expireUnpaidOrders();
    expect(tally.paid).toBe(1);
    const fresh = await Order.findById(order._id);
    expect(fresh.paymentStatus).toBe("Paid");
    expect(fresh.orderStatus).toBe("pending");
    expect(await stockOf(product)).toBe(8);
  });

  it("does not cancel when the provider cannot be asked", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product, age: 2 * 60 * MIN, checkoutAge: 2 * 60 * MIN });
    jest.spyOn(monnify, "verifyCharge").mockRejectedValue(new Error("ECONNRESET"));

    const tally = await expireUnpaidOrders();
    expect(tally.failed).toBe(1);
    const fresh = await Order.findById(order._id);
    expect(fresh.orderStatus).toBe("pending");
    expect(fresh.processingLock).toBe(false);
  });
});

describe("a payment that arrives after cancellation", () => {
  const charge = (order) => ({
    status: "succeeded",
    reference: order.paymentIntent.id,
    providerTransactionId: `MNFY|${uniq()}`,
    amount: order.paymentIntent.amount,
    currency: "NGN",
  });
  const actor = { userId: null, role: "system", ip: "test" };

  it("revives the order and takes its stock again when it is still there", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product });
    await transitionOrder({ orderId: order._id, toStatus: "cancelled", role: "system" });
    expect(await stockOf(product)).toBe(10);

    const out = await settleOrderPayment({ orderId: order._id, provider: "monnify", charge: charge(order), source: "webhook", actor });
    expect(out.result).toBe("settled");
    const fresh = await Order.findById(order._id);
    expect(fresh.orderStatus).toBe("pending");
    expect(fresh.paymentStatus).toBe("Paid");
    expect(await stockOf(product)).toBe(8);
  });

  it("refuses to book it, and alerts the admins, when the stock has gone", async () => {
    const { buyer, product } = await fixture();
    const order = await placeOrder({ buyer, product });
    await transitionOrder({ orderId: order._id, toStatus: "cancelled", role: "system" });
    await Product.updateOne({ _id: product._id }, { quantity: 1 });

    await expect(
      settleOrderPayment({ orderId: order._id, provider: "monnify", charge: charge(order), source: "webhook", actor }),
    ).rejects.toMatchObject({ code: "order_cancelled" });
    expect(notifyAdmins).toHaveBeenCalledWith("Card payment could not be booked", expect.stringMatching(/Refund/), expect.any(Object));

    const fresh = await Order.findById(order._id);
    expect(fresh.orderStatus).toBe("cancelled");
    expect(fresh.paymentStatus).not.toBe("Paid");
    expect(await stockOf(product)).toBe(1);
  });

  it("is a SettlementError, so the webhook does not retry it forever", () => {
    expect(new SettlementError("x", "order_cancelled")).toBeInstanceOf(Error);
  });
});

describe("POST /api/order/:id/cancel", () => {
  const cancel = (token, id, body = {}) =>
    request(app).post(`/api/order/${id}/cancel`).set("Authorization", `Bearer ${token}`).send(body);

  it("cancels an unpaid online order and puts the stock back", async () => {
    const { buyer, token, product } = await fixture();
    const order = await placeOrder({ buyer, product });

    const list = await request(app).get("/api/order/my-orders").set("Authorization", `Bearer ${token}`);
    const row = list.body.data.orders?.find?.((o) => String(o.id) === String(order._id)) ??
      list.body.data.find?.((o) => String(o.id) === String(order._id));
    expect(row).toMatchObject({ canCancel: true, canPay: true });
    expect(new Date(row.payBy).getTime()).toBeGreaterThan(Date.now());

    const res = await cancel(token, order._id, { reason: "Changed my mind" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "cancelled", canCancel: false, payBy: null });
    expect(await stockOf(product)).toBe(10);
    expect((await Order.findById(order._id)).statusHistory.at(-1).role).toBe("buyer");
  });

  it("cancels a cash order the seller has not accepted", async () => {
    const { buyer, token, product } = await fixture();
    const order = await placeOrder({ buyer, product, paymentMethod: "cash" });
    expect((await cancel(token, order._id)).status).toBe(200);
  });

  it("refuses a paid online order, an accepted order and someone else's order", async () => {
    const { buyer, token, product } = await fixture();
    const paid = await placeOrder({ buyer, product, paymentStatus: "Paid" });
    const accepted = await placeOrder({ buyer, product, paymentMethod: "cash", orderStatus: "confirmed" });
    const { token: stranger } = await createTestUser();

    const r1 = await cancel(token, paid._id);
    expect(r1.status).toBe(409);
    expect(r1.body.code).toBe("paid_use_refund");

    const r2 = await cancel(token, accepted._id);
    expect(r2.status).toBe(409);
    expect(r2.body.code).toBe("already_accepted");

    const unpaid = await placeOrder({ buyer, product });
    expect((await cancel(stranger, unpaid._id)).status).toBe(404);
    expect((await Order.findById(unpaid._id)).orderStatus).toBe("pending");
  });

  it("answers paid_use_refund when the provider shows the payment went through", async () => {
    const { buyer, token, product } = await fixture();
    const order = await placeOrder({ buyer, product, checkoutAge: 2 * MIN });
    jest.spyOn(monnify, "verifyCharge").mockResolvedValue({
      status: "succeeded",
      reference: order.paymentIntent.reference,
      providerTransactionId: `MNFY|${uniq()}`,
      amount: 2000,
      currency: "NGN",
    });

    const res = await cancel(token, order._id);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("paid_use_refund");
    expect(res.body.data).toMatchObject({ isPaid: true });
    expect((await Order.findById(order._id)).orderStatus).toBe("pending");
  });
});

describe("starting a payment for an expired order", () => {
  it("is refused once the payment deadline has passed", async () => {
    const { buyer, token, product } = await fixture();
    const order = await placeOrder({ buyer, product, age: 61 * MIN });
    const init = jest.spyOn(monnify, "initializeCheckout");

    const res = await request(app)
      .post("/api/payment/initialize")
      .set("Authorization", `Bearer ${token}`)
      .send({ orderId: String(order._id) });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/expired/);
    expect(init).not.toHaveBeenCalled();
  });
});
