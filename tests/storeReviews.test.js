/**
 * Seller reviews — the shop card's "rate this seller" button.
 *   POST /api/store/:id/reviews, GET /api/store/:id/reviews,
 *   blending into the shop's public rating, and admin moderation.
 */
jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));
jest.mock("../config/redisClient", () => ({
  get: jest.fn().mockResolvedValue(null),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  incr: jest.fn().mockResolvedValue(1),
  disconnect: jest.fn(),
}));

const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../app");
const Order = require("../models/orderModel");
const Store = require("../models/storeModel");
const StoreReview = require("../models/storeReviewModel");
const { createTestUser, createTestSeller, createTestProduct } = require("./helpers");

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const activeShop = async () => {
  const seller = await createTestSeller();
  await Store.updateOne({ _id: seller.store._id }, { status: "active" });
  return seller;
};

const deliveredOrder = (storeId, buyerId, orderStatus = "delivered") =>
  Order.create({
    products: [{ product: new mongoose.Types.ObjectId(), count: 1, store: storeId }],
    orderedBy: buyerId,
    deliveryMethod: "delivery_agent",
    deliveryAddress: "12 Test Road, Lagos",
    orderStatus,
    paymentStatus: "Paid",
    paymentIntent: { amount: 5000, currency: "NGN" },
  });

const rate = (storeId, token, body) =>
  request(app).post(`/api/store/${storeId}/reviews`).set(bearer(token)).send(body);

describe("POST /api/store/:id/reviews", () => {
  it("lets a buyer with a delivered order rate the seller, once, and update it", async () => {
    const { store } = await activeShop();
    const { user, token } = await createTestUser();
    await deliveredOrder(store._id, user._id);

    const first = await rate(store._id, token, { rating: 5, comment: "  Great seller  " });
    expect(first.status).toBe(201);
    expect(first.body.data).toMatchObject({ rating: 5, comment: "Great seller", status: "active" });

    const second = await rate(store._id, token, { rating: 3 });
    expect(second.status).toBe(201);
    expect(await StoreReview.countDocuments({ store: store._id })).toBe(1);

    const saved = await Store.findById(store._id).lean();
    expect(saved.sellerRating).toEqual({ average: 3, count: 1 });
  });

  it("refuses buyers without a delivered order from the shop", async () => {
    const { store } = await activeShop();
    const { store: other } = await activeShop();
    const { user, token } = await createTestUser();
    await deliveredOrder(store._id, user._id, "inTransit");
    await deliveredOrder(other._id, user._id);

    const res = await rate(store._id, token, { rating: 4 });
    expect(res.status).toBe(403);
  });

  it("refuses the shop's owner", async () => {
    const { store, user, token } = await activeShop();
    await deliveredOrder(store._id, user._id);
    expect((await rate(store._id, token, { rating: 5 })).status).toBe(403);
  });

  it("validates the rating and comment", async () => {
    const { store } = await activeShop();
    const { user, token } = await createTestUser();
    await deliveredOrder(store._id, user._id);
    for (const body of [{}, { rating: 0 }, { rating: 6 }, { rating: 4.5 }, { rating: 4, comment: 3 }, { rating: 4, comment: "x".repeat(1001) }]) {
      expect((await rate(store._id, token, body)).status).toBe(400);
    }
  });

  it("needs auth, and 404s hidden shops", async () => {
    const { store } = await activeShop();
    expect((await request(app).post(`/api/store/${store._id}/reviews`).send({ rating: 5 })).status).toBe(401);

    await Store.updateOne({ _id: store._id }, { isVisible: false });
    const { token } = await createTestUser();
    expect((await rate(store._id, token, { rating: 5 })).status).toBe(404);
  });
});

describe("GET /api/store/:id/reviews", () => {
  it("lists active reviews with a summary, and tells the viewer whether they can rate", async () => {
    const { store } = await activeShop();
    const a = await createTestUser();
    const b = await createTestUser();
    await deliveredOrder(store._id, a.user._id);
    await deliveredOrder(store._id, b.user._id);
    await rate(store._id, a.token, { rating: 5, comment: "Lovely" });
    await rate(store._id, b.token, { rating: 2 });

    const guest = await request(app).get(`/api/store/${store._id}/reviews`);
    expect(guest.status).toBe(200);
    expect(guest.body.data.summary).toEqual({
      average: 3.5,
      count: 2,
      breakdown: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 },
    });
    expect(guest.body.data.reviews).toHaveLength(2);
    expect(guest.body.data.reviews[0]).not.toHaveProperty("order");
    expect(guest.body.data.viewer).toBeNull();

    const fives = await request(app).get(`/api/store/${store._id}/reviews?rating=5`);
    expect(fives.body.data.reviews.map((r) => r.rating)).toEqual([5]);

    const mine = await request(app).get(`/api/store/${store._id}/reviews`).set(bearer(a.token));
    expect(mine.body.data.viewer).toMatchObject({ canReview: true, myReview: { rating: 5, comment: "Lovely" } });

    const stranger = await createTestUser();
    const theirs = await request(app).get(`/api/store/${store._id}/reviews`).set(bearer(stranger.token));
    expect(theirs.body.data.viewer).toEqual({ canReview: false, myReview: null });
  });
});

describe("shop rating blends product and seller reviews", () => {
  it("counts each review once on the store page", async () => {
    const { store } = await activeShop();
    // 4★ × 3 product reviews
    await createTestProduct(store._id, { slug: `blend-${Date.now()}`, rating: { average: 4, count: 3 } });
    const { user, token } = await createTestUser();
    await deliveredOrder(store._id, user._id);
    await rate(store._id, token, { rating: 2 });

    const res = await request(app).get(`/api/store/${store._id}`);
    expect(res.status).toBe(200);
    // (4×3 + 2×1) / 4 = 3.5
    expect(res.body.rating).toEqual({ average: 3.5, count: 4 });
  });
});

describe("admin moderation of seller reviews", () => {
  it("lists them and hiding one drops it from the seller rating", async () => {
    const { store } = await activeShop();
    const { user, token } = await createTestUser();
    await deliveredOrder(store._id, user._id);
    const created = await rate(store._id, token, { rating: 1, comment: "spam" });

    const { token: adminToken } = await createTestUser({ role: ["admin"], activeRole: "admin" });
    const auth = bearer(adminToken);
    const listed = await request(app).get("/api/admin/reviews/store").set(auth);
    expect(listed.status).toBe(200);
    expect(listed.body.data.reviews.map((r) => r._id)).toContain(created.body.data._id);

    const hidden = await request(app)
      .put(`/api/admin/reviews/store/${created.body.data._id}/status`)
      .set(auth)
      .send({ status: "hidden" });
    expect(hidden.status).toBe(200);
    expect((await Store.findById(store._id).lean()).sellerRating).toEqual({ average: 0, count: 0 });

    // Editing a hidden review doesn't un-hide it.
    await rate(store._id, token, { rating: 2 });
    expect((await StoreReview.findById(created.body.data._id).lean()).status).toBe("hidden");
  });
});
