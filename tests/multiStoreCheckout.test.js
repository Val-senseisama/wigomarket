jest.mock("../config/redisClient", () => ({
  get: jest.fn().mockResolvedValue(null),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  incr: jest.fn().mockResolvedValue(1),
  lPush: jest.fn().mockResolvedValue(1),
  lTrim: jest.fn().mockResolvedValue("OK"),
}));
jest.mock("../services/alertService", () => ({ notifyAdmins: jest.fn().mockResolvedValue() }));
jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));

const request = require("supertest");
const app = require("../app");
const Store = require("../models/storeModel");
const Product = require("../models/productModel");
const Order = require("../models/orderModel");
const Transaction = require("../models/transactionModel");
const Wallet = require("../models/walletModel");
const monnify = require("../services/payments/monnifyProvider");
const deliveryFeeService = require("../services/deliveryFeeService");
const { settleOrderPayment } = require("../services/orderPaymentSettlement");
const { createTestUser, createTestSeller, createTestProduct } = require("./helpers");

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;
const ACTOR = { userId: null, role: "system", ip: "test" };

afterEach(() => jest.restoreAllMocks());

const authed = (token) => ({
  get: (url) => request(app).get(url).set("Authorization", `Bearer ${token}`),
  post: (url) => request(app).post(url).set("Authorization", `Bearer ${token}`),
  put: (url) => request(app).put(url).set("Authorization", `Bearer ${token}`),
});

const FORM = {
  customer: { firstName: "Ada", lastName: "Obi", phone: "08123000000" },
  address: "3 Buyer Close",
  state: "Lagos",
  city: "Ikeja",
};

const shop = async (lng) => {
  const seller = await createTestSeller();
  await Store.updateOne(
    { _id: seller.store._id },
    { status: "active", address: `${uniq()} Shop Road`, location: { type: "Point", coordinates: [lng, 6.5] } },
  );
  return seller;
};

/** A buyer whose cart has rice from shop A (2 × ₦1,000) and beans from shop B (1 × ₦3,000). */
const twoShopCart = async () => {
  const a = await shop(3.3);
  const b = await shop(3.4);
  const rice = await createTestProduct(a.store._id, { title: `Rice ${uniq()}`, slug: `rice-${uniq()}`, price: 900, listedPrice: 1000, quantity: 10 });
  const beans = await createTestProduct(b.store._id, { title: `Beans ${uniq()}`, slug: `beans-${uniq()}`, price: 2700, listedPrice: 3000, quantity: 10 });
  const buyer = await createTestUser();
  const api = authed(buyer.token);
  await api.post("/api/user/add-cart").send({ productId: rice._id, count: 2, select: true }).expect(200);
  await api.post("/api/user/add-cart").send({ productId: beans._id, select: true }).expect(200);
  return { a, b, rice, beans, buyer, api };
};

/** Rider fee by shop: ₦500 from shop A (lng 3.3), ₦800 from shop B. */
const feesByShop = () =>
  jest.spyOn(deliveryFeeService, "calculateDeliveryFee").mockImplementation(async (from) => ({
    fee: from.lng === 3.3 ? 500 : 800,
    distance: 4,
    estimatedTime: 15,
  }));

describe("checkout across shops", () => {
  it("places one order per shop, in one group, each with only its own shop's lines", async () => {
    const { a, b, rice, beans, buyer, api } = await twoShopCart();
    const res = await api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash" });
    expect(res.status).toBe(201);
    const { orders, order, checkoutGroup, totals } = res.body.data;
    expect(orders).toHaveLength(2);
    expect(order.id).toBe(orders[0].id);
    expect(totals).toMatchObject({ deliveryFee: 0, total: 5000 });
    expect(orders.every((o) => o.checkoutGroup === checkoutGroup)).toBe(true);

    const stored = await Order.find({ orderedBy: buyer.user._id }).lean();
    expect(stored).toHaveLength(2);
    const byStore = new Map(stored.map((o) => [String(o.products[0].store), o]));
    const oa = byStore.get(String(a.store._id));
    const ob = byStore.get(String(b.store._id));
    expect(oa.products.map((l) => String(l.store))).toEqual([String(a.store._id)]);
    expect(ob.products.map((l) => String(l.store))).toEqual([String(b.store._id)]);
    expect(oa.paymentIntent.amount).toBe(2000);
    expect(ob.paymentIntent.amount).toBe(3000);
    expect(oa.orderNumber).not.toBe(ob.orderNumber);

    expect((await Product.findById(rice._id)).quantity).toBe(8);
    expect((await Product.findById(beans._id)).quantity).toBe(9);
  });

  it("prices rider delivery per shop and charges each order its own fee", async () => {
    const { a, b, api } = await twoShopCart();
    feesByShop();
    const body = { ...FORM, deliveryMethod: "delivery_agent", location: { lat: 6.6, lng: 3.35 } };

    const q = await api.post("/api/checkout/quote").send(body);
    expect(q.status).toBe(200);
    expect(q.body.data.summary).toMatchObject({ deliveryFee: 1300, total: 6300 });
    expect(q.body.data.shipments).toEqual([
      expect.objectContaining({ store: expect.objectContaining({ id: String(a.store._id) }), itemsTotal: 2000, deliveryFee: 500, total: 2500 }),
      expect.objectContaining({ store: expect.objectContaining({ id: String(b.store._id) }), itemsTotal: 3000, deliveryFee: 800, total: 3800 }),
    ]);

    const res = await api.post("/api/checkout/place-order").send({ ...body, paymentMethod: "cash" });
    expect(res.status).toBe(201);
    expect(res.body.data.totals).toMatchObject({ deliveryFee: 1300, total: 6300 });
    const fees = res.body.data.orders.map((o) => [o.totals.deliveryFee, o.totals.total]);
    expect(fees).toEqual([[500, 2500], [800, 3800]]);
  });

  it("one seller can only move its own order; the other shop's order is untouched", async () => {
    const { a, b, rice, beans, api } = await twoShopCart();
    const res = await api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash" });
    const [oa, ob] = res.body.data.orders;

    const sellerA = authed(a.token);
    const cross = await sellerA.put(`/api/store/orders/${ob.id}/status`).send({ status: "cancelled" });
    expect(cross.status).toBe(403);

    const own = await sellerA.put(`/api/store/orders/${oa.id}/status`).send({ status: "cancelled" });
    expect(own.status).toBe(200);
    expect((await Order.findById(ob.id)).orderStatus).toBe("pending");
    expect((await Product.findById(rice._id)).quantity).toBe(10);
    expect((await Product.findById(beans._id)).quantity).toBe(9);
  });

  it("a retried checkout (same clientSideId) returns every order of the group", async () => {
    const { buyer, api } = await twoShopCart();
    const body = { ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash", clientSideId: `cs-${uniq()}` };
    const first = await api.post("/api/checkout/place-order").send(body);
    const again = await api.post("/api/checkout/place-order").send(body);
    expect(again.status).toBe(200);
    expect(again.body.data.orders.map((o) => o.id)).toEqual(first.body.data.orders.map((o) => o.id));
    expect(await Order.countDocuments({ orderedBy: buyer.user._id })).toBe(2);
  });
});

describe("one payment for every order of a checkout", () => {
  const placeOnline = async () => {
    const ctx = await twoShopCart();
    const init = jest
      .spyOn(monnify, "initializeCheckout")
      .mockResolvedValue({ checkoutUrl: "https://checkout.example/x", providerReference: "MNFY|x" });
    const res = await ctx.api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "online" });
    expect(res.status).toBe(201);
    return { ...ctx, init, res, orderIds: res.body.data.orders.map((o) => o.id) };
  };

  const chargeFor = (reference, amount) => ({
    status: "succeeded",
    reference,
    providerTransactionId: `MNFY|${uniq()}`,
    amount,
    currency: "NGN",
  });

  it("opens one checkout for the group total, recorded on every order", async () => {
    const { init, res, orderIds } = await placeOnline();
    expect(init).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ amount: 5000 }));
    expect(res.body.data.payment).toMatchObject({ status: "started", amount: 5000 });

    const reference = res.body.data.payment.reference;
    const orders = await Order.find({ _id: { $in: orderIds } });
    expect(orders.every((o) => o.paymentIntent.references.includes(reference))).toBe(true);
  });

  it("one charge settles every order: one ledger entry per order, each seller credited", async () => {
    const { a, b, res, orderIds } = await placeOnline();
    const reference = res.body.data.payment.reference;

    const out = await settleOrderPayment({ orderId: orderIds[1], provider: "monnify", charge: chargeFor(reference, 5000), source: "webhook", actor: ACTOR });
    expect(out.result).toBe("settled");
    expect(out.orders).toHaveLength(2);

    const orders = await Order.find({ _id: { $in: orderIds } });
    expect(orders.map((o) => o.paymentStatus)).toEqual(["Paid", "Paid"]);
    expect(await Transaction.countDocuments({ type: "order_payment", relatedEntity: { $exists: true }, "relatedEntity.id": { $in: orderIds } })).toBe(2);
    expect((await Wallet.findOne({ user: a.user._id })).balance).toBe(1800);
    expect((await Wallet.findOne({ user: b.user._id })).balance).toBe(2700);

    // The webhook for the same charge books nothing more.
    const again = await settleOrderPayment({ orderId: orderIds[0], provider: "monnify", charge: { ...chargeFor(reference, 5000), providerTransactionId: out.transaction.metadata.externalTransactionId }, source: "verify", actor: ACTOR });
    expect(again.result).toBe("already_paid");
    expect(await Transaction.countDocuments({ type: "order_payment", "relatedEntity.id": { $in: orderIds } })).toBe(2);
  });

  it("refuses a charge for only one shop's share", async () => {
    const { res, orderIds } = await placeOnline();
    await expect(
      settleOrderPayment({ orderId: orderIds[0], provider: "monnify", charge: chargeFor(res.body.data.payment.reference, 2000), source: "webhook", actor: ACTOR }),
    ).rejects.toMatchObject({ code: "amount_mismatch" });
    const orders = await Order.find({ _id: { $in: orderIds } });
    expect(orders.map((o) => o.paymentStatus)).toEqual(["Unpaid", "Unpaid"]);
  });

  it("paying again after one shop's order was cancelled covers only the rest", async () => {
    const { buyer, api, orderIds, res } = await placeOnline();
    // Cancelling asks the provider first; the checkout is still unpaid.
    jest.spyOn(monnify, "verifyCharge").mockResolvedValue({ status: "pending", reference: res.body.data.payment.reference });
    await api.post(`/api/order/${orderIds[0]}/cancel`).expect(200);

    const init = jest.spyOn(monnify, "initializeCheckout").mockResolvedValue({ checkoutUrl: "https://checkout.example/y" });
    const retry = await authed(buyer.token).post("/api/payment/initialize").send({ orderId: orderIds[1] });
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ amount: 3000 });
    expect(retry.body.data.orderIds).toEqual([orderIds[1]]);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ amount: 3000 }));
  });
});

describe("POST /api/payment/verify", () => {
  it("does not hand the buyer the commission breakdown", async () => {
    const { res, buyer, orderIds } = await (async () => {
      const ctx = await twoShopCart();
      jest.spyOn(monnify, "initializeCheckout").mockResolvedValue({ checkoutUrl: "https://checkout.example/x" });
      const r = await ctx.api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "online" });
      return { ...ctx, res: r, orderIds: r.body.data.orders.map((o) => o.id) };
    })();
    jest.spyOn(monnify, "verifyCharge").mockResolvedValue({
      status: "succeeded",
      reference: res.body.data.payment.reference,
      providerTransactionId: `MNFY|${uniq()}`,
      amount: 5000,
      currency: "NGN",
    });

    const v = await authed(buyer.token).post("/api/payment/verify").send({ orderId: orderIds[0] });
    expect(v.status).toBe(200);
    expect(v.body.data).not.toHaveProperty("commission");
    expect(v.body.data.orderIds.map(String).sort()).toEqual([...orderIds].sort());
  });
});
