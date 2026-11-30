jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));
jest.mock("../services/receiptService", () => ({
  generatePaymentReceipt: jest.fn(),
  generateTransactionStatement: jest.fn(),
}));

const fs = require("fs");
const os = require("os");
const path = require("path");
const request = require("supertest");
const cloudinary = require("cloudinary").v2;
const app = require("../app");
const Order = require("../models/orderModel");
const Store = require("../models/storeModel");
const Transaction = require("../models/transactionModel");
const VATConfig = require("../models/vatConfigModel");
const receiptService = require("../services/receiptService");
const { createTestUser, createTestSeller, createTestProduct } = require("./helpers");

const auth = (token) => ({ Authorization: `Bearer ${token}` });

describe("GET /api/payment/commissions", () => {
  it("is gone — it handed buyers the seller's bank details and margins", async () => {
    const { token } = await createTestUser();
    const res = await request(app).get("/api/payment/commissions").set(auth(token));
    expect(res.status).toBe(404);
  });
});

describe("GET /api/product/products (legacy listing)", () => {
  it("returns buyer cards without the seller's price", async () => {
    const { store } = await createTestSeller();
    await createTestProduct(store._id, { title: "Legacy Kettle", price: 800, listedPrice: 1000, quantity: 5 });

    const res = await request(app).get("/api/product/products").query({ search: "Legacy Kettle" });
    expect(res.status).toBe(200);
    expect(res.body.data.products).toHaveLength(1);
    const card = res.body.data.products[0];
    expect(card).not.toHaveProperty("price");
    expect(JSON.stringify(card)).not.toMatch(/"price":800/);
    expect(res.body.data.pagination).toMatchObject({ currentPage: 1, totalProducts: 1, hasPrev: false });
    expect(res.body.data.filters.priceRange).toEqual({ min: 1000, max: 1000 });
  });

  it("treats search and brand as text, not regular expressions", async () => {
    const res = await request(app).get("/api/product/products").query({ search: "(a+)+$", brand: "[" });
    expect(res.status).toBe(200);
    expect(res.body.data.products).toEqual([]);
  });

  it("caps the page size at 100", async () => {
    const res = await request(app).get("/api/product/products").query({ limit: 100000 });
    expect(res.status).toBe(200);
    expect(res.body.data.products.length).toBeLessThanOrEqual(100);
  });

  it("leaves out products of suspended shops", async () => {
    const { store } = await createTestSeller();
    await createTestProduct(store._id, { title: "Suspended Shop Item", quantity: 5 });
    await Store.updateOne({ _id: store._id }, { status: "suspended" });

    const res = await request(app).get("/api/product/products").query({ search: "Suspended Shop Item" });
    expect(res.status).toBe(200);
    expect(res.body.data.products).toHaveLength(0);
  });

  it("rejects a malformed store id", async () => {
    const res = await request(app).get("/api/product/products").query({ store: "not-an-id" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/upload/signature", () => {
  const sign = (token, body) => request(app).post("/api/upload/signature").set(auth(token)).send(body);

  it("requires a known folder", async () => {
    const { token } = await createTestUser();
    expect((await sign(token, {})).status).toBe(400);
    expect((await sign(token, { folder: "anything/i/like" })).status).toBe(400);
  });

  it("limits folders by role", async () => {
    const { token: buyer } = await createTestUser();
    const { token: seller } = await createTestSeller();
    const { token: rider } = await createTestUser({ role: ["dispatch"], activeRole: "dispatch" });
    const { token: adminInBuyerMode } = await createTestUser({ role: ["admin", "buyer"], activeRole: "buyer" });

    expect((await sign(buyer, { folder: "profiles" })).status).toBe(200);
    expect((await sign(buyer, { folder: "products" })).status).toBe(403);
    expect((await sign(seller, { folder: "products" })).status).toBe(200);
    expect((await sign(buyer, { folder: "dispatch-documents" })).status).toBe(403);
    expect((await sign(rider, { folder: "dispatch-documents" })).status).toBe(200);
    expect((await sign(seller, { folder: "categories" })).status).toBe(403);
    expect((await sign(adminInBuyerMode, { folder: "categories" })).status).toBe(403);
  });

  it("signs allowed_formats, so it cannot be dropped", async () => {
    const { token } = await createTestSeller();
    const res = await sign(token, { folder: "products" });
    expect(res.status).toBe(200);
    expect(res.body.uploadParams.allowed_formats).toBe("jpg,jpeg,png,webp,heic");
    expect(res.body.allowedFormats).not.toContain("pdf");

    const expected = cloudinary.utils.api_sign_request(res.body.uploadParams, process.env.CLOUDINARY_API_SECRET);
    expect(res.body.signature).toBe(expected);
    const withoutFormats = cloudinary.utils.api_sign_request(
      { timestamp: res.body.uploadParams.timestamp, folder: "products" },
      process.env.CLOUDINARY_API_SECRET,
    );
    expect(res.body.signature).not.toBe(withoutFormats);
  });

  it("allows PDFs only for identity documents", async () => {
    const { token } = await createTestUser();
    const res = await sign(token, { folder: "store-nin" });
    expect(res.body.allowedFormats).toContain("pdf");
  });
});

describe("GET /api/payment/receipt/:orderId", () => {
  it("works with VAT configured, uses checkout prices and passes no commission data", async () => {
    const { user, token } = await createTestUser();
    const { store } = await createTestSeller();
    const product = await createTestProduct(store._id, { price: 800, listedPrice: 1000, quantity: 5 });

    const order = await Order.create({
      orderedBy: user._id,
      products: [{ product: product._id, count: 2, store: store._id, price: 700, listedPrice: 900 }],
      paymentIntent: { id: "pi_receipt", method: "card", amount: 1800, status: "paid" },
      paymentMethod: "card",
      paymentStatus: "Paid",
      deliveryMethod: "self_delivery",
      deliveryAddress: "1 Test Street",
    });
    await Transaction.create({
      transactionId: `TXN_RECEIPT_${Date.now()}`,
      reference: `Payment-${order._id}`,
      type: "order_payment",
      totalAmount: 1800,
      entries: [
        { account: "accounts_payable", userId: user._id, debit: 1800, credit: 0 },
        { account: "wallet_vendor", userId: user._id, debit: 0, credit: 1800 },
      ],
      relatedEntity: { type: "order", id: order._id },
      status: "completed",
    });
    await VATConfig.create({
      rates: { standard: 7.5 },
      responsibility: { platform: { threshold: 0 }, vendor: { threshold: 25000000 } },
      status: "active",
      effectiveDate: new Date(Date.now() - 1000),
    });

    const pdf = path.join(os.tmpdir(), `receipt-test-${Date.now()}.pdf`);
    fs.writeFileSync(pdf, "%PDF-1.4 test");
    receiptService.generatePaymentReceipt.mockResolvedValue(pdf);

    const res = await request(app).get(`/api/payment/receipt/${order._id}`).set(auth(token));
    expect(res.status).toBe(200);

    const args = receiptService.generatePaymentReceipt.mock.calls[0];
    expect(args).toHaveLength(3); // order, transaction, vatData — no commission breakdown
    expect(args[2]).toHaveProperty("responsibility");
  });
});
