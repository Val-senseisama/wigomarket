jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("../services/mapboxService", () => ({
  isConfigured: jest.fn().mockReturnValue(true),
  geocodeAddress: jest.fn().mockResolvedValue({
    lat: 6.5244,
    lng: 3.3792,
    formattedAddress: "Lagos, Nigeria",
    placeId: "test-place-id",
  }),
  reverseGeocode: jest.fn().mockResolvedValue({
    formattedAddress: "Lagos, Nigeria",
    components: {},
    placeId: "test-place-id",
  }),
  getPlaceAutocomplete: jest.fn().mockResolvedValue([]),
  getPlaceDetails: jest.fn().mockResolvedValue({
    lat: 6.5244,
    lng: 3.3792,
    formattedAddress: "Lagos, Nigeria",
    placeId: "test-place-id",
  }),
  getDistanceMatrix: jest.fn().mockResolvedValue({
    distanceMeters: 5000,
    durationSeconds: 900,
    distanceText: "5.0 km",
    durationText: "15 mins",
  }),
  getDirections: jest.fn().mockResolvedValue(null),
}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));

const request = require("supertest");
const app = require("../app");
const { createTestUser, createTestSeller, createTestProduct, setupCart } = require("./helpers");

describe("Orders - GET /api/order/my-orders", () => {
  it("returns 200 with empty orders list for new user", async () => {
    const { token } = await createTestUser();

    const res = await request(app)
      .get("/api/order/my-orders")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
  });

  it("rejects unauthenticated request", async () => {
    const res = await request(app).get("/api/order/my-orders");
    expect(res.status).toBe(401);
  });
});

describe("Orders - GET /api/order/:id", () => {
  it("returns 400 for invalid order id", async () => {
    const { token } = await createTestUser();

    const res = await request(app)
      .get("/api/order/invalid-id")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(400);
  });
});

describe("Orders - POST /api/order/create", () => {
  it("returns 400 when cart is empty", async () => {
    const { token } = await createTestUser();

    const res = await request(app)
      .post("/api/order/create")
      .set("Authorization", `Bearer ${token}`)
      .send({
        paymentMethod: "cash",
        deliveryMethod: "self_delivery",
        deliveryAddress: {
          street: "123 Test Street",
          city: "Lagos",
          state: "Lagos",
        },
      });

    // Empty cart should fail
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("snapshots unit prices onto each order line", async () => {
    const { user, token } = await createTestUser();
    const { store } = await createTestSeller();
    const product = await createTestProduct(store._id, { price: 4000, listedPrice: 4500 });
    await setupCart(user._id, product._id, store._id);

    const res = await request(app)
      .post("/api/order/create")
      .set("Authorization", `Bearer ${token}`)
      .send({
        paymentMethod: "card",
        deliveryMethod: "self_delivery",
        deliveryAddress: "123 Test Street, Lagos",
      });

    expect(res.status).toBeLessThan(300);
    const Order = require("../models/orderModel");
    const Product = require("../models/productModel");
    const order = await Order.findOne({ orderedBy: user._id }).lean();
    expect(order.products[0]).toMatchObject({ price: 4000, listedPrice: 4500 });

    // A later price edit leaves the order untouched.
    await Product.updateOne({ _id: product._id }, { price: 9000, listedPrice: 9900 });
    const again = await Order.findById(order._id).lean();
    expect(again.products[0]).toMatchObject({ price: 4000, listedPrice: 4500 });
  });

  it("charges current prices and pays the product's own shop, whatever the stored cart says", async () => {
    const { user, token } = await createTestUser();
    const { store } = await createTestSeller();
    const { store: otherStore } = await createTestSeller();
    const product = await createTestProduct(store._id, { price: 4000, listedPrice: 4500 });
    // A stale line: wrong shop, stale line price and total.
    const Cart = require("../models/cartModel");
    await Cart.create({
      owner: user._id,
      products: [{ product: product._id, count: 2, price: 1, store: otherStore._id, selected: true }],
      cartTotal: 1,
    });

    const res = await request(app)
      .post("/api/order/create")
      .set("Authorization", `Bearer ${token}`)
      .send({ paymentMethod: "card", deliveryMethod: "self_delivery", deliveryAddress: "123 Test Street, Lagos" });

    expect(res.status).toBeLessThan(300);
    const Order = require("../models/orderModel");
    const order = await Order.findOne({ orderedBy: user._id }).lean();
    expect(String(order.products[0].store)).toBe(String(store._id));
    expect(order.paymentIntent.amount - (order.deliveryFee || 0)).toBe(9000);
  });

  it("rejects order creation without auth", async () => {
    const res = await request(app).post("/api/order/create").send({
      paymentMethod: "cash",
      deliveryMethod: "self_delivery",
      deliveryAddress: { street: "123 Test", city: "Lagos", state: "Lagos" },
    });

    expect(res.status).toBe(401);
  });

  it("rejects order with missing required fields", async () => {
    const { token } = await createTestUser();

    const res = await request(app)
      .post("/api/order/create")
      .set("Authorization", `Bearer ${token}`)
      .send({ paymentMethod: "cash" }); // missing deliveryMethod and deliveryAddress

    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
