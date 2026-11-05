jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));

const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../app");
const Order = require("../models/orderModel");
const DispatchProfile = require("../models/dispatchProfileModel");
const Wallet = require("../models/walletModel");
const Transaction = require("../models/transactionModel");
const AuditLog = require("../models/auditLogModel");
const { createTestUser, createTestSeller, createTestProduct } = require("./helpers");

const asAdmin = async () => {
  const { user, token } = await createTestUser({
    fullName: "Admin Person",
    role: ["admin"],
    activeRole: "admin",
  });
  return { admin: user, auth: { Authorization: `Bearer ${token}` } };
};

const get = (path, auth) => request(app).get(path).set(auth);

const makeOrder = (store, product, overrides = {}) =>
  Order.create({
    products: [{ product: product._id, count: 1, store: store._id }],
    orderedBy: new mongoose.Types.ObjectId(),
    orderStatus: "pending",
    deliveryMethod: "delivery_agent",
    deliveryAddress: "1 Test Road, Lagos",
    paymentIntent: { amount: 1000, currency: "NGN" },
    ...overrides,
  });

let txSeq = 0;
const makeTx = (overrides = {}) => {
  txSeq += 1;
  return Transaction.create({
    transactionId: `TXN-TEST-${txSeq}`,
    reference: `REF-TEST-${txSeq}`,
    type: "wallet_deposit",
    totalAmount: 100,
    entries: [
      { account: "cash_account", debit: 100, credit: 0 },
      { account: "wallet_vendor", debit: 0, credit: 100 },
    ],
    status: "completed",
    ...overrides,
  });
};

describe("admin search input", () => {
  it.each(["+234", "(", "a[b", "*"])("treats %p as literal text instead of a 500", async (term) => {
    const { auth } = await asAdmin();
    for (const path of ["/api/admin/users", "/api/admin/stores", "/api/admin/orders", "/api/admin/audit-logs"]) {
      const param = path.endsWith("audit-logs") ? "action" : "search";
      const res = await get(`${path}?${param}=${encodeURIComponent(term)}`, auth);
      expect([path, res.status]).toEqual([path, 200]);
    }
  });

  it("matches a phone number that starts with +", async () => {
    const { auth } = await asAdmin();
    const { user } = await createTestUser({ fullName: "Plus Phone", mobile: "+2348011112222" });

    const res = await get(`/api/admin/users?search=${encodeURIComponent("+23480111")}`, auth);

    expect(res.status).toBe(200);
    expect(res.body.data.users.map((u) => u._id)).toEqual([String(user._id)]);
  });
});

describe("malformed ids", () => {
  it("returns 400, not 500, for a malformed path id", async () => {
    const { auth } = await asAdmin();
    for (const path of ["/api/admin/users/not-an-id", "/api/admin/stores/nope", "/api/admin/dispatch-profiles/123"]) {
      const res = await get(path, auth);
      expect([path, res.status, res.body.message]).toEqual([path, 400, "Invalid id"]);
    }
  });
});

describe("self-lockout guards", () => {
  it("won't let an admin drop their own admin role", async () => {
    const { admin, auth } = await asAdmin();
    const res = await request(app)
      .put(`/api/admin/users/${admin._id}/roles`)
      .set(auth)
      .send({ roles: ["buyer"] });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/own admin role/);
  });

  it("still lets an admin add roles to themselves", async () => {
    const { admin, auth } = await asAdmin();
    const res = await request(app)
      .put(`/api/admin/users/${admin._id}/roles`)
      .set(auth)
      .send({ roles: ["admin", "buyer"] });
    expect(res.status).toBe(200);
  });

  it("won't let an admin change their own status, but can change others'", async () => {
    const { admin, auth } = await asAdmin();
    const self = await request(app).put(`/api/admin/users/${admin._id}/status`).set(auth).send({ status: "blocked" });
    expect(self.status).toBe(400);

    const { user } = await createTestUser();
    const other = await request(app).put(`/api/admin/users/${user._id}/status`).set(auth).send({ status: "blocked" });
    expect(other.status).toBe(200);
  });
});

describe("audit and app log query validation", () => {
  it("falls back to defaults for non-numeric paging", async () => {
    const { auth } = await asAdmin();
    const res = await get("/api/admin/audit-logs?page=abc&limit=xyz", auth);
    expect(res.status).toBe(200);
    expect(res.body.data.pagination.page).toBe(1);
  });

  it.each([
    ["userId=nope", /userId/],
    ["resourceId=nope", /resourceId/],
    ["startDate=not-a-date", /startDate/],
    ["startDate=2026-02-01&endDate=2026-01-01", /on or before/],
  ])("rejects %s with a 400", async (query, message) => {
    const { auth } = await asAdmin();
    const res = await get(`/api/admin/audit-logs?${query}`, auth);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(message);
  });

  it("treats a bare endDate as the whole Lagos day", async () => {
    const { auth } = await asAdmin();
    const log = await AuditLog.create({ action: "test.late_evening", resource: { type: "system" } });
    // 22:30 Lagos time on 2026-03-10 (21:30 UTC).
    await AuditLog.collection.updateOne({ _id: log._id }, { $set: { createdAt: new Date("2026-03-10T21:30:00Z") } });

    const res = await get("/api/admin/audit-logs?action=late_evening&startDate=2026-03-10&endDate=2026-03-10", auth);

    expect(res.status).toBe(200);
    expect(res.body.data.logs.map((l) => l._id)).toEqual([String(log._id)]);
  });
});

describe("GET /api/admin/orders store and buyer filters", () => {
  it("scopes rows and tab counts to the store and buyer", async () => {
    const { auth } = await asAdmin();
    const a = await createTestSeller();
    const b = await createTestSeller();
    const productA = await createTestProduct(a.store._id, { slug: `pa-${Date.now()}` });
    const productB = await createTestProduct(b.store._id, { slug: `pb-${Date.now()}` });
    const buyer = new mongoose.Types.ObjectId();
    const mine = await makeOrder(a.store, productA, { orderedBy: buyer });
    await makeOrder(a.store, productA);
    await makeOrder(b.store, productB, { orderedBy: buyer });

    const byStore = await get(`/api/admin/orders?store=${a.store._id}`, auth);
    expect(byStore.status).toBe(200);
    expect(byStore.body.data.pagination.total).toBe(2);
    expect(byStore.body.data.counts.all).toBe(2);

    const byBoth = await get(`/api/admin/orders?store=${a.store._id}&buyer=${buyer}`, auth);
    expect(byBoth.body.data.orders.map((o) => o.id)).toEqual([String(mine._id)]);
  });

  it("rejects a malformed store or buyer id", async () => {
    const { auth } = await asAdmin();
    for (const q of ["store=nope", "buyer=nope"]) {
      const res = await get(`/api/admin/orders?${q}`, auth);
      expect(res.status).toBe(400);
    }
  });
});

describe("GET /api/admin/stores/:id", () => {
  it("returns the store with product and order counts", async () => {
    const { auth } = await asAdmin();
    const { store, user } = await createTestSeller();
    const product = await createTestProduct(store._id, { slug: `s1-${Date.now()}` });
    await createTestProduct(store._id, { slug: `s2-${Date.now()}`, status: "hidden" });
    await makeOrder(store, product, { orderStatus: "pending" });
    await makeOrder(store, product, { orderStatus: "delivered" });

    const res = await get(`/api/admin/stores/${store._id}`, auth);

    expect(res.status).toBe(200);
    expect(res.body.data.store.name).toBe(store.name);
    expect(res.body.data.store.owner.email).toBe(user.email);
    expect(res.body.data.products.total).toBe(2);
    expect(res.body.data.products.byStatus).toEqual(
      expect.arrayContaining([
        { _id: "active", count: 1 },
        { _id: "hidden", count: 1 },
      ]),
    );
    expect(res.body.data.orders.total).toBe(2);
    expect(res.body.data.orders.byStatus).toEqual(
      expect.arrayContaining([
        { _id: "pending", count: 1 },
        { _id: "delivered", count: 1 },
      ]),
    );
  });

  it("404s for an unknown store", async () => {
    const { auth } = await asAdmin();
    const res = await get(`/api/admin/stores/${new mongoose.Types.ObjectId()}`, auth);
    expect(res.status).toBe(404);
  });
});

describe("dispatch profiles", () => {
  const makeProfile = async (userOverrides, plateNumber) => {
    const { user } = await createTestUser({ role: ["dispatch"], activeRole: "dispatch", ...userOverrides });
    const profile = await DispatchProfile.create({
      user: user._id,
      vehicleInfo: { type: "motorcycle", make: "Honda", model: "CG", plateNumber },
    });
    return { user, profile };
  };

  it("GET /:id returns one profile with its user", async () => {
    const { auth } = await asAdmin();
    const { user, profile } = await makeProfile({ fullName: "Rider One" }, "LAG-111-AA");

    const res = await get(`/api/admin/dispatch-profiles/${profile._id}`, auth);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
    expect(res.body.data.setupLevel).toBe(1);
  });

  it("searches by rider name and plate number", async () => {
    const { auth } = await asAdmin();
    const { profile: chidi } = await makeProfile({ fullName: "Chidi Rider" }, "LAG-222-BB");
    const { profile: tunde } = await makeProfile({ fullName: "Tunde Rider" }, "ABJ-333-CC");

    const byName = await get("/api/admin/dispatch-profiles?search=chidi", auth);
    expect(byName.body.data.profiles.map((p) => p._id)).toEqual([String(chidi._id)]);

    const byPlate = await get("/api/admin/dispatch-profiles?search=abj-333", auth);
    expect(byPlate.body.data.profiles.map((p) => p._id)).toEqual([String(tunde._id)]);
  });
});

describe("GET /api/admin/wallets search", () => {
  it("filters wallets by owner", async () => {
    const { auth } = await asAdmin();
    const { user: ada } = await createTestUser({ fullName: "Ada Wallet" });
    const { user: bola } = await createTestUser({ fullName: "Bola Wallet" });
    const adaWallet = await Wallet.create({ user: ada._id });
    await Wallet.create({ user: bola._id });

    const res = await get("/api/admin/wallets?search=ada%20wal", auth);

    expect(res.status).toBe(200);
    expect(res.body.data.wallets.map((w) => w._id)).toEqual([String(adaWallet._id)]);
  });
});

describe("ledger", () => {
  it("lists transactions newest first with filter values", async () => {
    const { auth } = await asAdmin();
    await makeTx();
    await makeTx({ type: "wallet_withdrawal", status: "pending" });

    const res = await get("/api/admin/transactions", auth);

    expect(res.status).toBe(200);
    expect(res.body.data.pagination.total).toBe(2);
    expect(res.body.data.filters.types).toContain("order_payment");
    expect(res.body.data.filters.accounts).toContain("wallet_vendor");

    const pending = await get("/api/admin/transactions?status=pending&type=wallet_withdrawal", auth);
    expect(pending.body.data.transactions).toHaveLength(1);
  });

  it("matches account and userId on the same entry", async () => {
    const { auth } = await asAdmin();
    const seller = new mongoose.Types.ObjectId();
    const sellerWallet = await makeTx({
      entries: [
        { account: "cash_account", debit: 100 },
        { account: "wallet_vendor", userId: seller, credit: 100 },
      ],
    });
    // Same user, but on a different account.
    await makeTx({
      entries: [
        { account: "wallet_dispatch", userId: seller, debit: 100 },
        { account: "wallet_vendor", credit: 100 },
      ],
    });

    const res = await get(`/api/admin/transactions?account=wallet_vendor&userId=${seller}`, auth);

    expect(res.body.data.transactions.map((t) => t.transactionId)).toEqual([sellerWallet.transactionId]);
  });

  it.each([["type=bogus"], ["account=bogus"], ["userId=nope"], ["dateFrom=garbage"]])("rejects %s", async (q) => {
    const { auth } = await asAdmin();
    const res = await get(`/api/admin/transactions?${q}`, auth);
    expect(res.status).toBe(400);
  });

  it("returns one transaction with the transactions that offset it", async () => {
    const { auth } = await asAdmin();
    const original = await makeTx({ type: "wallet_withdrawal" });
    const refund = await makeTx({ metadata: { notes: "refund", originalTransactionId: original.transactionId } });

    const res = await get(`/api/admin/transactions/${original.transactionId}`, auth);

    expect(res.status).toBe(200);
    expect(res.body.data.transaction.transactionId).toBe(original.transactionId);
    expect(res.body.data.related.map((t) => t.transactionId)).toEqual([refund.transactionId]);

    const missing = await get("/api/admin/transactions/NOPE", auth);
    expect(missing.status).toBe(404);
  });
});

describe("Transaction metadata", () => {
  // These keys were silently stripped by strict mode before being declared.
  it("persists the link from a compensating transaction to the original", async () => {
    const reversedBy = new mongoose.Types.ObjectId();
    const tx = await makeTx({
      metadata: { originalTransactionId: "TXN-ORIGINAL", reversalReason: "duplicate", reversedBy },
    });
    const stored = await Transaction.collection.findOne({ _id: tx._id });
    expect(stored.metadata).toMatchObject({
      originalTransactionId: "TXN-ORIGINAL",
      reversalReason: "duplicate",
      reversedBy,
    });
  });
});
