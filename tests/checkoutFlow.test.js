/**
 * Cart variants and "Add Order" selection → checkout → buyer orders, tracking
 * and the "Have you received your order?" prompt; per-line refunds.
 */
jest.mock("../config/redisClient", () => ({
  get: jest.fn().mockResolvedValue(null),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  incr: jest.fn().mockResolvedValue(1),
  lPush: jest.fn().mockResolvedValue(1),
  lTrim: jest.fn().mockResolvedValue("OK"),
  disconnect: jest.fn(),
}));
jest.mock("../services/alertService", () => ({ notifyAdmins: jest.fn().mockResolvedValue() }));
jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));

const request = require("supertest");
const app = require("../app");
const Store = require("../models/storeModel");
const Product = require("../models/productModel");
const Cart = require("../models/cartModel");
const Order = require("../models/orderModel");
const User = require("../models/userModel");
const SupportRequest = require("../models/supportRequestModel");
const monnify = require("../services/payments/monnifyProvider");
const { notifyAdmins } = require("../services/alertService");
const { transitionOrder } = require("../services/orderTransitionService");
const { getRefundableItems } = require("../services/orderRefundService");
const deliveryFeeService = require("../services/deliveryFeeService");
const appConfig = require("../config/appConfig");
const { createTestUser, createTestSeller, createTestProduct, getOrCreateCategory } = require("./helpers");

let seq = 0;
const uniq = () => `${Date.now()}${++seq}`;

const authed = (token) => ({
  get: (url) => request(app).get(url).set("Authorization", `Bearer ${token}`),
  post: (url) => request(app).post(url).set("Authorization", `Bearer ${token}`),
  put: (url) => request(app).put(url).set("Authorization", `Bearer ${token}`),
  patch: (url) => request(app).patch(url).set("Authorization", `Bearer ${token}`),
  del: (url) => request(app).delete(url).set("Authorization", `Bearer ${token}`),
});

const shop = async () => {
  const seller = await createTestSeller();
  await Store.updateOne({ _id: seller.store._id }, { status: "active", address: "5 Shop Road, Benin City" });
  return seller;
};

/** A T-shirt in Size × Color: L/Brown ₦250,000 (5), M/Brown ₦240,000 (2), L/Black (0). */
const tshirt = async (storeId) => {
  const category = await getOrCreateCategory();
  return Product.create({
    title: `One Life Tee ${uniq()}`,
    slug: `tee-${uniq()}`,
    description: "Tee",
    category: category._id,
    store: storeId,
    productType: "variable",
    optionTypes: [
      { name: "Size", values: ["M", "L"] },
      { name: "Color", values: ["Brown", "Black"] },
    ],
    variants: [
      { price: 245000, listedPrice: 250000, quantity: 5, options: [{ name: "Size", value: "L" }, { name: "Color", value: "Brown" }] },
      { price: 235000, listedPrice: 240000, quantity: 2, options: [{ name: "Size", value: "M" }, { name: "Color", value: "Brown" }] },
      { price: 245000, listedPrice: 250000, quantity: 0, options: [{ name: "Size", value: "L" }, { name: "Color", value: "Black" }] },
    ],
    price: 235000,
    listedPrice: 240000,
    quantity: 7,
  });
};

const FORM = {
  customer: { firstName: "Rosaline", lastName: "Uche", phone: "08123000000", additionalPhone: "08123000001" },
  address: "11, New Rosaline Lane, Offe Nova Road",
  state: "Edo",
  city: "Benin City",
};

describe("cart variants", () => {
  it("needs a choice for a product with versions, and keeps each combination on its own line", async () => {
    const { store } = await shop();
    const tee = await tshirt(store._id);
    const { token } = await createTestUser();
    const api = authed(token);

    const none = await api.post("/api/user/add-cart").send({ productId: tee._id });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe("variant_required");

    const unknown = await api.post("/api/user/add-cart").send({ productId: tee._id, options: { Size: "XL", Color: "Brown" } });
    expect(unknown.body.code).toBe("variant_not_found");

    const oos = await api.post("/api/user/add-cart").send({ productId: tee._id, options: { Size: "L", Color: "Black" } });
    expect(oos.status).toBe(400);
    expect(oos.body.message).toMatch(/out of stock/);

    await api.post("/api/user/add-cart").send({ productId: tee._id, options: { color: "brown", size: "l" } }).expect(200);
    const mId = tee.variants[1]._id;
    await api.post("/api/user/add-cart").send({ productId: tee._id, variantId: mId, count: 2 }).expect(200);
    const again = await api.post("/api/user/add-cart").send({ productId: tee._id, options: [{ name: "Size", value: "L" }, { name: "Color", value: "Brown" }] });
    expect(again.status).toBe(200);

    const items = again.body.data.items;
    expect(items).toHaveLength(2);
    const l = items.find((i) => i.variant.label === "L | Brown");
    const m = items.find((i) => i.variant.label === "M | Brown");
    expect(l).toMatchObject({ count: 2, unitPrice: 250000, lineTotal: 500000, maxQuantity: 5, selected: false });
    expect(m).toMatchObject({ count: 2, unitPrice: 240000, maxQuantity: 2 });
    expect(l.product.cartQuantity).toBe(4); // summed across the product's lines

    // Stock is per variant.
    const over = await api.post("/api/user/add-cart").send({ productId: tee._id, variantId: mId });
    expect(over.status).toBe(400);

    // productId is ambiguous with two lines; lineId is not.
    const amb = await api.put("/api/user/update-cart").send({ productId: tee._id, newCount: 1 });
    expect(amb.status).toBe(409);
    const upd = await api.put("/api/user/update-cart").send({ lineId: l.lineId, newCount: 3 });
    expect(upd.body.data.items.find((i) => i.lineId === l.lineId).count).toBe(3);

    const del = await api.del(`/api/user/cart/${m.lineId}`);
    expect(del.body.data.items).toHaveLength(1);
  });
});

describe("Add Order selection", () => {
  it("summarises only the selected, available lines and refuses to select an unbuyable one", async () => {
    const { store } = await shop();
    const a = await createTestProduct(store._id, { title: `A ${uniq()}`, slug: `a-${uniq()}`, listedPrice: 1000, listedCompareAtPrice: 1500 });
    const b = await createTestProduct(store._id, { title: `B ${uniq()}`, slug: `b-${uniq()}`, listedPrice: 3000 });
    const gone = await createTestProduct(store._id, { title: `C ${uniq()}`, slug: `c-${uniq()}`, quantity: 1 });
    const { token } = await createTestUser();
    const api = authed(token);
    await api.post("/api/user/add-cart").send({ productId: a._id, count: 2 });
    await api.post("/api/user/add-cart").send({ productId: b._id });
    const added = await api.post("/api/user/add-cart").send({ productId: gone._id });
    await Product.updateOne({ _id: gone._id }, { quantity: 0 });

    expect(added.body.data.summary).toMatchObject({ lineCount: 0, total: 0, canCheckout: false });
    const lineOf = (body, id) => body.data.items.find((i) => i.productId === String(id)).lineId;

    const sel = await api.patch("/api/user/cart/selection").send({ lineIds: [lineOf(added.body, a._id)], selected: true });
    expect(sel.status).toBe(200);
    expect(sel.body.data.summary).toMatchObject({
      lineCount: 1, itemCount: 2, subtotal: 3000, discount: 1000, total: 2000, deliveryFee: null, canCheckout: true,
    });

    const bad = await api.patch("/api/user/cart/selection").send({ lineIds: [lineOf(added.body, gone._id)], selected: true });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("out_of_stock");

    const all = await api.patch("/api/user/cart/selection").send({ all: true, selected: true });
    expect(all.body.data.summary).toMatchObject({ lineCount: 2, total: 5000 });
    expect(all.body.data.items.find((i) => i.productId === String(gone._id)).selected).toBe(false);

    const none = await api.patch("/api/user/cart/selection").send({ all: true, selected: false });
    expect(none.body.data.summary.canCheckout).toBe(false);
  });
});

/** A buyer with L/Brown ×2 (selected), M/Brown ×1 (selected) and a plain product (not selected). */
const readyCart = async () => {
  const seller = await shop();
  const tee = await tshirt(seller.store._id);
  const mug = await createTestProduct(seller.store._id, { title: `Mug ${uniq()}`, slug: `mug-${uniq()}`, listedPrice: 5000 });
  const buyer = await createTestUser();
  const api = authed(buyer.token);
  await api.post("/api/user/add-cart").send({ productId: tee._id, options: { Size: "L", Color: "Brown" }, count: 2, select: true });
  await api.post("/api/user/add-cart").send({ productId: tee._id, options: { Size: "M", Color: "Brown" }, select: true });
  await api.post("/api/user/add-cart").send({ productId: mug._id });
  return { seller, tee, mug, buyer, api };
};

describe("checkout", () => {
  it("GET /api/checkout prefills, lists the shop as the pick-up point and offers both payments", async () => {
    const { api, seller } = await readyCart();
    const res = await api.get("/api/checkout");
    expect(res.status).toBe(200);
    const d = res.body.data;
    expect(d.items).toHaveLength(2);
    expect(d.summary).toMatchObject({ lineCount: 2, itemCount: 3, total: 740000, deliveryFee: null });
    expect(d.canPlaceOrder).toBe(true);
    const pickup = d.deliveryOptions.find((o) => o.method === "self_delivery");
    expect(pickup).toMatchObject({ available: true, fee: 0 });
    expect(pickup.pickupPoints).toEqual([expect.objectContaining({ storeId: String(seller.store._id), address: "5 Shop Road, Benin City" })]);
    expect(d.paymentOptions.map((o) => [o.method, o.available])).toEqual([["online", true], ["cash", true]]);
    expect(d.profile).toMatchObject({ saved: false, firstName: "Test" });
  });

  it("saves the profile for next time", async () => {
    const { api } = await readyCart();
    const res = await api.put("/api/checkout/profile").send({ ...FORM, deliveryMethod: "self_delivery" });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ saved: true, firstName: "Rosaline", city: "Benin City", deliveryMethod: "self_delivery" });
    expect((await api.get("/api/checkout")).body.data.profile.phone).toBe("08123000000");
    expect((await api.put("/api/checkout/profile").send({ phone: "nope" })).status).toBe(400);
  });

  it("quotes pick-up as free", async () => {
    const { api } = await readyCart();
    const res = await api.post("/api/checkout/quote").send({ deliveryMethod: "self_delivery" });
    expect(res.status).toBe(200);
    expect(res.body.data.summary).toMatchObject({ deliveryFee: 0, total: 740000 });
  });

  it("places a cash order from the selected lines: variant prices and stock, customer details, rest of the cart kept", async () => {
    const { api, tee, mug, buyer } = await readyCart();
    const body = { ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash", clientSideId: `cs-${uniq()}` };

    const res = await api.post("/api/checkout/place-order").send(body);
    expect(res.status).toBe(201);
    expect(res.body.data.payment).toBeNull();
    expect(res.body.data.nextStep).toBe("done");
    const o = res.body.data.order;
    expect(o).toMatchObject({ paymentMethod: "cash", statusLabel: "Order Placed", canPay: false, itemCount: 3 });
    expect(o.totals).toMatchObject({ itemsTotal: 740000, deliveryFee: 0, total: 740000 });
    expect(o.items.map((i) => i.variant.label).sort()).toEqual(["L | Brown", "M | Brown"]);
    expect(o.customer).toMatchObject({ firstName: "Rosaline", phone: "08123000000" });

    const order = await Order.findById(o.id).lean();
    const lLine = order.products.find((l) => l.options.some((x) => x.value === "L"));
    expect(lLine).toMatchObject({ count: 2, price: 245000, listedPrice: 250000 });
    expect(order.deliveryAddress).toBe("11, New Rosaline Lane, Offe Nova Road, Benin City, Edo");

    const fresh = await Product.findById(tee._id).lean();
    expect(fresh.quantity).toBe(4);
    expect(fresh.variants.map((v) => v.quantity)).toEqual([3, 1, 0]);
    expect(fresh.variants.map((v) => v.sold)).toEqual([2, 1, 0]);

    const cart = await Cart.findOne({ owner: buyer.user._id }).lean();
    expect(cart.products.map((l) => String(l.product))).toEqual([String(mug._id)]);

    // Same clientSideId → the same order.
    const again = await api.post("/api/checkout/place-order").send(body);
    expect(again.status).toBe(200);
    expect(again.body.data.order.id).toBe(o.id);
    expect(await Order.countDocuments({ orderedBy: buyer.user._id })).toBe(1);

    // Nothing selected now.
    const empty = await api.post("/api/checkout/place-order").send({ ...body, clientSideId: undefined });
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe("nothing_selected");

    // Cancelling returns stock to the variants.
    await transitionOrder({ orderId: o.id, toStatus: "cancelled", role: "admin" });
    const restored = await Product.findById(tee._id).lean();
    expect(restored.quantity).toBe(7);
    expect(restored.variants.map((v) => v.quantity)).toEqual([5, 2, 0]);
  });

  it("starts online payment straight away, and keeps the order if the provider is down", async () => {
    const { api } = await readyCart();
    const init = jest
      .spyOn(monnify, "initializeCheckout")
      .mockResolvedValue({ checkoutUrl: "https://checkout.example/x", providerReference: "MNFY|x" });
    const res = await api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "online" });
    expect(res.status).toBe(201);
    expect(res.body.data.payment).toMatchObject({ status: "started", payment_url: "https://checkout.example/x" });
    expect(res.body.data.nextStep).toBe("redirect_to_payment");
    expect(res.body.data.order).toMatchObject({ paymentMethod: "online", canPay: true, statusLabel: "Awaiting Payment" });
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 740000, customer: expect.objectContaining({ phone: "08123000000", name: "Rosaline Uche" }) }),
    );
    init.mockRestore();

    const second = await readyCart();
    const down = jest.spyOn(monnify, "initializeCheckout").mockRejectedValue(new Error("ECONNRESET"));
    const res2 = await second.api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "online" });
    expect(res2.status).toBe(201);
    expect(res2.body.data.payment.status).toBe("failed_to_start");
    expect(res2.body.data.nextStep).toBe("retry_payment");
    down.mockRestore();
  });

  it("validates the form and refuses an out-of-stock selected line", async () => {
    const { api, tee } = await readyCart();
    const bad = await api.post("/api/checkout/place-order").send({ deliveryMethod: "self_delivery", paymentMethod: "cash" });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toEqual(expect.arrayContaining(["firstName is required", "address is required"]));

    await Product.updateOne({ _id: tee._id }, { $set: { "variants.1.quantity": 0 } });
    const oos = await api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash" });
    expect(oos.status).toBe(400);
    expect(oos.body.code).toBe("out_of_stock");
    expect(oos.body.message).toMatch(/M \| Brown/);
  });
});

describe("checkout races and limits", () => {
  const riderBody = { ...FORM, deliveryMethod: "delivery_agent", location: { lat: 6.33, lng: 5.62 } };

  it("refuses when the selection changes between pricing and ordering", async () => {
    const { api, mug, buyer } = await readyCart();
    const fee = jest.spyOn(deliveryFeeService, "calculateDeliveryFee").mockImplementation(async () => {
      // Another tab ticks the mug while the fee is being priced.
      await Cart.updateOne({ owner: buyer.user._id, "products.product": mug._id }, { $set: { "products.$.selected": true } });
      return { fee: 1000, distance: 3, estimatedTime: 10 };
    });
    const res = await api.post("/api/checkout/place-order").send({ ...riderBody, paymentMethod: "cash" });
    fee.mockRestore();
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("cart_changed");
    expect(await Order.countDocuments({ orderedBy: buyer.user._id })).toBe(0);
  });

  it("applies the cash limit to the total including the delivery fee", async () => {
    const { api, buyer } = await readyCart();
    const fee = jest.spyOn(deliveryFeeService, "calculateDeliveryFee").mockResolvedValue({ fee: 1000, distance: 3, estimatedTime: 10 });
    const before = appConfig.checkout.cashOnDelivery.maxAmount;
    appConfig.checkout.cashOnDelivery.maxAmount = 740500; // items 740,000 + fee 1,000 is over
    try {
      const res = await api.post("/api/checkout/place-order").send({ ...riderBody, paymentMethod: "cash" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("cash_unavailable");
      expect(await Order.countDocuments({ orderedBy: buyer.user._id })).toBe(0);
    } finally {
      appConfig.checkout.cashOnDelivery.maxAmount = before;
      fee.mockRestore();
    }
  });
});

describe("buyer orders", () => {
  const placed = async () => {
    const ctx = await readyCart();
    const res = await ctx.api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "delivery_agent", paymentMethod: "cash", location: { lat: 6.33, lng: 5.62 } });
    expect(res.status).toBe(201);
    return { ...ctx, orderId: res.body.data.order.id };
  };

  it("lists orders with rows, expected delivery and actions; tracks with a timeline", async () => {
    const { api, orderId } = await placed();
    const list = await api.get("/api/order/my-orders?status=ongoing");
    expect(list.status).toBe(200);
    const [o] = list.body.data.orders;
    expect(o).toMatchObject({ id: orderId, statusLabel: "Order Placed", canTrack: true, deliveryMethodLabel: "WiGo Rider" });
    expect(o.expectedDelivery.from).toBeTruthy();
    expect(o.items[0]).toMatchObject({ canRate: false, isRated: false });
    expect(list.body.data.pagination).toMatchObject({ page: 1, total: 1 });
    expect(list.body.data.awaitingConfirmation).toEqual([]);

    await transitionOrder({ orderId, toStatus: "confirmed", role: "admin" });
    await transitionOrder({ orderId, toStatus: "preparing", role: "admin" });
    await transitionOrder({ orderId, toStatus: "pickUpReady", role: "admin" });
    const track = await api.get(`/api/order/${orderId}/track`);
    expect(track.status).toBe(200);
    expect(track.body.data.timeline.map((s) => [s.key, s.completed, s.current])).toEqual([
      ["placed", true, false],
      ["confirmed", true, false],
      ["out_for_delivery", true, true],
      ["delivered", false, false],
    ]);
    expect(track.body.data.timeline[2].description).toMatch(/Pending pickup/);
    expect(track.body.data.sellers).toHaveLength(1);

    const stranger = await createTestUser();
    expect((await authed(stranger.token).get(`/api/order/${orderId}/track`)).status).toBe(404);
    expect((await authed(stranger.token).get(`/api/order/${orderId}`)).status).toBe(404);
    expect((await api.get(`/api/order/${orderId}`)).status).toBe(200);
  });

  it("prompts after the rider confirms; Not yet opens a support request, Yes completes delivery", async () => {
    const { api, orderId, buyer } = await placed();
    const rider = await createTestUser({ role: ["dispatch"], activeRole: "dispatch" });
    await Order.updateOne(
      { _id: orderId },
      // deliveryFee 0: this test is about the prompt, not the rider's payout.
      { deliveryAgent: rider.user._id, orderStatus: "inTransit", deliveryFee: 0, deliveryConfirmation: { agentConfirmed: true, agentConfirmedAt: new Date() } },
    );

    const waiting = await api.get("/api/order/awaiting-confirmation");
    expect(waiting.body.data.map((o) => o.id)).toEqual([orderId]);
    expect(waiting.body.data[0].items[0].title).toMatch(/One Life Tee/);
    expect((await api.get("/api/order/my-orders")).body.data.awaitingConfirmation).toHaveLength(1);

    const notYet = await api.post(`/api/order/${orderId}/delivery-response`).send({ received: false, note: "Nobody came" });
    expect(notYet.status).toBe(200);
    expect(notYet.body.data.supportReference).toMatch(/^SR-/);
    expect(notYet.body.data.order).toMatchObject({ awaitingYourConfirmation: false, canConfirmReceipt: true });
    expect(await SupportRequest.countDocuments({ user: buyer.user._id })).toBe(1);
    expect(notifyAdmins).toHaveBeenCalled();
    expect((await api.get("/api/order/awaiting-confirmation")).body.data).toEqual([]);

    // The rider confirms again → the prompt is back.
    await Order.updateOne({ _id: orderId }, { "deliveryConfirmation.agentConfirmedAt": new Date(Date.now() + 1000) });
    expect((await api.get("/api/order/awaiting-confirmation")).body.data).toHaveLength(1);

    const yes = await api.post(`/api/order/${orderId}/delivery-response`).send({ received: true });
    expect(yes.status).toBe(200);
    expect(yes.body.data.delivered).toBe(true);
    expect(yes.body.data.order).toMatchObject({ statusLabel: "Delivered", canTrack: false, expectedDelivery: null });
    expect(yes.body.data.order.items.every((i) => i.canRate)).toBe(true);

    const twice = await api.post(`/api/order/${orderId}/delivery-response`).send({ received: true });
    expect(twice.status).toBe(409);
  });
});

describe("refunds per order line", () => {
  it("lists each variant line separately at its own price", async () => {
    const { api, buyer } = await readyCart();
    const res = await api.post("/api/checkout/place-order").send({ ...FORM, deliveryMethod: "self_delivery", paymentMethod: "cash" });
    await Order.updateOne({ _id: res.body.data.order.id }, { paymentStatus: "Paid" });
    const refundable = await getRefundableItems(res.body.data.order.id, buyer.user._id);
    const items = refundable.stores[0].items;
    expect(items.map((i) => [i.variant, i.unitPrice, i.purchased]).sort()).toEqual([
      ["L | Brown", 250000, 2],
      ["M | Brown", 240000, 1],
    ]);
    expect(items[0].lineId).toBeTruthy();
  });
});
