jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));

// Only the bank-name lookup is exercised against a provider here.
const mockResolveAccount = jest.fn();
jest.mock("../services/payments", () => {
  const actual = jest.requireActual("../services/payments");
  return {
    ...actual,
    getProvider: () => ({ name: "monnify", resolveAccount: mockResolveAccount }),
  };
});

const request = require("supertest");
const mongoose = require("mongoose");
const app = require("../app");
const audit = require("../services/auditService");
const AuditLog = require("../models/auditLogModel");
const Wallet = require("../models/walletModel");
const WalletDrift = require("../models/walletDriftModel");
const Transaction = require("../models/transactionModel");
const Product = require("../models/productModel");
const Category = require("../models/categoryModel");
const Rating = require("../models/ratingModel");
const DispatchProfile = require("../models/dispatchProfileModel");
const { compareNames } = require("../controllers/admin/verification");
const { createTestUser, createTestSeller, createTestProduct, setupCart } = require("./helpers");

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const asAdmin = async () => {
  const { user, token } = await createTestUser({ fullName: "Ops Admin", role: ["admin"], activeRole: "admin" });
  return { admin: user, auth: bearer(token) };
};

let keySeq = 0;
const freshKey = () => `test-key-${Date.now()}-${++keySeq}`;

const makeWallet = async (overrides = {}, userOverrides = {}) => {
  const { user } = await createTestUser({ fullName: "Ada Seller", role: ["seller"], activeRole: "seller", ...userOverrides });
  const wallet = await Wallet.create({ user: user._id, ...overrides });
  return { user, wallet };
};

const adjust = (auth, walletId, body) =>
  request(app).post(`/api/admin/wallets/${walletId}/adjustments`).set(auth).send(body);

describe("audit entries with non-ObjectId resource ids", () => {
  it("are stored with the id in resource.ref instead of being dropped", async () => {
    audit.log({ action: "wallet.withdrawal_paid", resource: { type: "transaction", id: "WD_TXN_123_ABC" } });
    await audit.flush();

    const entry = await AuditLog.findOne({ action: "wallet.withdrawal_paid" }).lean();
    expect(entry).not.toBeNull();
    expect(entry.resource.ref).toBe("WD_TXN_123_ABC");
    expect(entry.resource.id).toBeUndefined();
  });

  it("can be found by that ref through the audit-log filter", async () => {
    const { auth } = await asAdmin();
    audit.log({ action: "wallet.withdrawal_approved", resource: { type: "transaction", id: "TXN_FIND_ME" } });
    await audit.flush();

    const res = await request(app).get("/api/admin/audit-logs?resourceId=TXN_FIND_ME").set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.logs.map((l) => l.action)).toEqual(["wallet.withdrawal_approved"]);
  });
});

describe("manual wallet adjustments", () => {
  it("credits the wallet with a balanced ledger row the reconciliation agrees with", async () => {
    const { auth } = await asAdmin();
    const { user, wallet } = await makeWallet();

    const res = await adjust(auth, wallet._id, { direction: "credit", amount: 1500.5, reason: "Goodwill", idempotencyKey: freshKey() });

    expect(res.status).toBe(201);
    expect(res.body.data.balance).toBe(1500.5);
    const txn = await Transaction.findOne({ transactionId: res.body.data.transaction.transactionId }).lean();
    expect(txn.type).toBe("system_adjustment");
    expect(txn.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ account: "operating_expenses", debit: 1500.5 }),
        expect.objectContaining({ account: "wallet_vendor", credit: 1500.5 }),
      ]),
    );
    expect(await audit.ledgerBalance(user._id)).toBe(1500.5);

    const check = await request(app).post(`/api/admin/wallets/${wallet._id}/reconcile`).set(auth);
    expect(check.body.data.driftKobo).toBe(0);

    const logged = await AuditLog.findOne({ action: "finance.wallet_credit_adjustment" }).lean();
    expect(logged.metadata.amount).toBe(1500.5);
  });

  it("applies a repeated idempotency key only once", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await makeWallet();
    const body = { direction: "credit", amount: 200, reason: "Once", idempotencyKey: freshKey() };

    const first = await adjust(auth, wallet._id, body);
    const second = await adjust(auth, wallet._id, body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.replayed).toBe(true);
    expect((await Wallet.findById(wallet._id)).balance).toBe(200);
    expect(await Transaction.countDocuments({ type: "system_adjustment" })).toBe(1);
  });

  it("uses the dispatch wallet account for riders", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await makeWallet({}, { role: ["dispatch"], activeRole: "dispatch" });
    const res = await adjust(auth, wallet._id, { direction: "credit", amount: 10, reason: "Tip", idempotencyKey: freshKey() });
    expect(res.body.data.transaction.entries.map((e) => e.account)).toContain("wallet_dispatch");
  });

  it("debits down to the minimum balance and no further", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await makeWallet();
    await adjust(auth, wallet._id, { direction: "credit", amount: 100, reason: "Seed", idempotencyKey: freshKey() });
    await Wallet.updateOne({ _id: wallet._id }, { $set: { "limits.minimumBalance": 30 } });

    const tooMuch = await adjust(auth, wallet._id, { direction: "debit", amount: 80, reason: "Recover", idempotencyKey: freshKey() });
    expect(tooMuch.status).toBe(409);

    const ok = await adjust(auth, wallet._id, { direction: "debit", amount: 70, reason: "Recover", idempotencyKey: freshKey() });
    expect(ok.status).toBe(201);
    expect(ok.body.data.balance).toBe(30);
  });

  it.each([
    [{ direction: "sideways", amount: 1, reason: "x" }, /direction/],
    [{ direction: "credit", amount: 0, reason: "x" }, /positive/],
    [{ direction: "credit", amount: 1.234, reason: "x" }, /2 decimal/],
    [{ direction: "credit", amount: 1, reason: "  " }, /reason/],
    [{ direction: "credit", amount: 1, reason: "x", idempotencyKey: "short" }, /idempotencyKey/],
  ])("rejects %p", async (body, message) => {
    const { auth } = await asAdmin();
    const { wallet } = await makeWallet();
    const res = await adjust(auth, wallet._id, { idempotencyKey: freshKey(), ...body });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(message);
  });

  it("refuses an inactive wallet", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await makeWallet({ status: "frozen" });
    const res = await adjust(auth, wallet._id, { direction: "credit", amount: 5, reason: "x", idempotencyKey: freshKey() });
    expect(res.status).toBe(409);
  });
});

describe("transaction reversal", () => {
  it("reverses a manual adjustment and restores the wallet, once", async () => {
    const { auth } = await asAdmin();
    const { user, wallet } = await makeWallet();
    const credited = await adjust(auth, wallet._id, { direction: "credit", amount: 250, reason: "Mistake", idempotencyKey: freshKey() });
    const { transactionId } = credited.body.data.transaction;

    const res = await request(app)
      .post(`/api/admin/transactions/${transactionId}/reverse`)
      .set(auth)
      .send({ reason: "Credited the wrong seller" });

    expect(res.status).toBe(200);
    expect(res.body.data.original.status).toBe("reversed");
    expect((await Wallet.findById(wallet._id)).balance).toBe(0);
    expect(await audit.ledgerBalance(user._id)).toBe(0);

    const reversal = await Transaction.findOne({ transactionId: res.body.data.reversal.transactionId }).lean();
    expect(reversal.metadata.originalTransactionId).toBe(transactionId);

    const logged = await AuditLog.findOne({ action: "finance.transaction_reversed" }).lean();
    expect(logged.status).toBe("success");
    expect(logged.metadata.reversalId).toBe(reversal.transactionId);

    const again = await request(app).post(`/api/admin/transactions/${transactionId}/reverse`).set(auth).send({ reason: "again" });
    expect(again.status).toBe(409);
  });

  it.each([
    ["order_payment", /refund/],
    ["wallet_withdrawal", /payout flow|reject/],
    ["order_refund", /cannot be reversed/],
  ])("refuses %s transactions", async (type, message) => {
    const { auth } = await asAdmin();
    await Transaction.create({
      transactionId: `TXN-${type}`,
      reference: `REF-${type}`,
      type,
      totalAmount: 10,
      entries: [
        { account: "cash_account", debit: 10 },
        { account: "commission_revenue", credit: 10 },
      ],
      status: "completed",
    });
    const res = await request(app).post(`/api/admin/transactions/TXN-${type}/reverse`).set(auth).send({ reason: "no" });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(message);
  });

  it("applies the same rules on the legacy /api/transactions route", async () => {
    const { auth } = await asAdmin();
    await Transaction.create({
      transactionId: "TXN-LEGACY",
      reference: "REF-LEGACY",
      type: "order_payment",
      totalAmount: 10,
      entries: [
        { account: "cash_account", debit: 10 },
        { account: "commission_revenue", credit: 10 },
      ],
      status: "completed",
    });
    const res = await request(app).post("/api/transactions/TXN-LEGACY/reverse").set(auth).send({ reason: "no" });
    expect(res.status).toBe(409);
  });
});

describe("wallet/ledger reconciliation", () => {
  // Withdrawals debit the wallet while the ledger row is still pending, and a
  // rejection books a separate refund entry. Counting only completed rows used
  // to report drift at both steps.
  it("finds no drift through a withdrawal that is requested and then rejected", async () => {
    const { auth } = await asAdmin();
    const { user, wallet } = await makeWallet();
    await adjust(auth, wallet._id, { direction: "credit", amount: 2000, reason: "Seed", idempotencyKey: freshKey() });
    const reconcile = () => request(app).post(`/api/admin/wallets/${wallet._id}/reconcile`).set(auth);

    const withdrawal = await Transaction.create({
      transactionId: "WD-RECON",
      reference: "WD-RECON",
      type: "wallet_withdrawal",
      relatedEntity: { type: "withdrawal", id: new mongoose.Types.ObjectId() },
      totalAmount: 1050,
      entries: [
        { account: "wallet_vendor", userId: user._id, debit: 1050 },
        { account: "bank_account", credit: 1000 },
        { account: "bank_transfer_fees", credit: 50 },
      ],
      status: "pending",
    });
    await Wallet.updateOne({ _id: wallet._id }, { $inc: { balance: -1050 } });
    expect((await reconcile()).body.data.driftKobo).toBe(0);

    await Transaction.updateOne({ _id: withdrawal._id }, { $set: { status: "cancelled" } });
    await Transaction.create({
      transactionId: "WD-RECON-REFUND",
      reference: "WD-RECON-REFUND",
      type: "wallet_deposit",
      totalAmount: 1050,
      entries: [
        { account: "bank_account", debit: 1050 },
        { account: "wallet_vendor", userId: user._id, credit: 1050 },
      ],
      status: "completed",
    });
    await Wallet.updateOne({ _id: wallet._id }, { $inc: { balance: 1050 } });

    const res = await reconcile();
    expect(res.body.data).toMatchObject({ walletBalance: 2000, ledgerBalance: 2000, driftKobo: 0 });
    expect(await WalletDrift.countDocuments()).toBe(0);
  });
});

describe("wallet drift records", () => {
  it("lists and closes a drift, requiring notes", async () => {
    const { auth } = await asAdmin();
    const { user, wallet } = await makeWallet();
    const drift = await WalletDrift.recordDrift({ wallet: wallet._id, user: user._id, walletBalance: 10, ledgerBalance: 0, driftKobo: 1000 });

    const list = await request(app).get("/api/admin/wallet-drifts?status=open").set(auth);
    expect(list.body.data.drifts.map((d) => d._id)).toEqual([String(drift._id)]);
    expect(list.body.data.drifts[0].drift).toBe(10);

    const noNotes = await request(app).put(`/api/admin/wallet-drifts/${drift._id}`).set(auth).send({ status: "resolved" });
    expect(noNotes.status).toBe(400);

    const closed = await request(app)
      .put(`/api/admin/wallet-drifts/${drift._id}`)
      .set(auth)
      .send({ status: "resolved", resolutionNotes: "Booked a correcting adjustment" });
    expect(closed.status).toBe(200);
    expect(closed.body.data.resolvedBy).toBeDefined();

    const reopen = await request(app).put(`/api/admin/wallet-drifts/${drift._id}`).set(auth).send({ status: "investigating" });
    expect(reopen.status).toBe(409);
  });
});

describe("withdrawal history", () => {
  const makeWithdrawal = (userId, overrides = {}) =>
    Transaction.create({
      transactionId: `WD-${new mongoose.Types.ObjectId()}`,
      reference: "WD-REF",
      type: "wallet_withdrawal",
      relatedEntity: { type: "withdrawal", id: new mongoose.Types.ObjectId() },
      totalAmount: 1050,
      entries: [
        { account: "wallet_vendor", userId, debit: 1050 },
        { account: "bank_account", credit: 1000 },
        { account: "bank_transfer_fees", debit: 0, credit: 50 },
      ],
      status: "pending",
      ...overrides,
    });

  it("lists awaiting withdrawals with the destination account", async () => {
    const { auth } = await asAdmin();
    const { user } = await makeWallet({
      bankAccounts: [{ accountName: "Ada Seller", accountNumber: "0123456789", bankName: "GTBank", bankCode: "058", phoneNumber: "08011112222", isDefault: true }],
    });
    await makeWithdrawal(user._id);
    await makeWithdrawal(user._id, { status: "completed" });

    const res = await request(app).get("/api/admin/withdrawals?status=awaiting").set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data.withdrawals).toHaveLength(1);
    const [row] = res.body.data.withdrawals;
    expect(row).toMatchObject({ status: "awaiting", totalDeduction: 1050 });
    expect(row.destination).toMatchObject({ accountNumber: "0123456789", isVerified: false });
    expect(res.body.data.counts.awaiting).toBe(1);

    const all = await request(app).get("/api/admin/withdrawals").set(auth);
    expect(all.body.data.pagination.total).toBe(2);
  });

  it("only re-checks payouts that are in transit", async () => {
    const { auth } = await asAdmin();
    const { user } = await makeWallet();
    const txn = await makeWithdrawal(user._id);
    const res = await request(app).post(`/api/admin/withdrawals/${txn.transactionId}/recheck`).set(auth);
    expect(res.status).toBe(409);
  });
});

describe("bank account verification", () => {
  const walletWithAccount = async () =>
    makeWallet({
      bankAccounts: [{ accountName: "Ada Seller", accountNumber: "0123456789", bankName: "GTBank", bankCode: "058", phoneNumber: "08011112222", isDefault: true }],
    });

  it("compares names regardless of order, case and punctuation", () => {
    expect(compareNames("SELLER, ADA N.", "Ada Seller")).toBe("match");
    expect(compareNames("ADA OKAFOR", "Ada Seller")).toBe("partial");
    expect(compareNames("CHIDI OKAFOR", "Ada Seller")).toBe("mismatch");
  });

  it("requires a fresh provider lookup before verifying, and records the bank's name", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await walletWithAccount();
    const accountId = wallet.bankAccounts[0]._id;
    const base = `/api/admin/wallets/${wallet._id}/bank-accounts/${accountId}`;

    const early = await request(app).put(`${base}/verification`).set(auth).send({ verified: true });
    expect(early.status).toBe(409);

    mockResolveAccount.mockResolvedValueOnce({ accountNumber: "0123456789", accountName: "SELLER ADA", bankCode: "058" });
    const resolved = await request(app).post(`${base}/resolve`).set(auth);
    expect(resolved.status).toBe(200);
    expect(resolved.body.data).toMatchObject({ resolvedName: "SELLER ADA", matchesStoredName: "match", matchesOwner: "match" });
    expect(mockResolveAccount).toHaveBeenCalledWith({ accountNumber: "0123456789", bankCode: "058" });

    const verified = await request(app).put(`${base}/verification`).set(auth).send({ verified: true });
    expect(verified.status).toBe(200);
    expect(verified.body.data).toMatchObject({ isVerified: true, verifiedName: "SELLER ADA" });

    const list = await request(app).get("/api/admin/bank-accounts?verified=true").set(auth);
    expect(list.body.data.accounts.map((a) => String(a.account._id))).toEqual([String(accountId)]);
  });

  it("won't verify an account edited after the bank lookup", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await walletWithAccount();
    const accountId = wallet.bankAccounts[0]._id;
    const base = `/api/admin/wallets/${wallet._id}/bank-accounts/${accountId}`;

    mockResolveAccount.mockResolvedValueOnce({ accountNumber: "0123456789", accountName: "SELLER ADA", bankCode: "058" });
    expect((await request(app).post(`${base}/resolve`).set(auth)).status).toBe(200);

    // The owner points the account elsewhere, but the old lookup survives
    // (e.g. a direct write racing the edit path's clean-up).
    await Wallet.updateOne(
      { _id: wallet._id, "bankAccounts._id": accountId },
      { $set: { "bankAccounts.$.accountNumber": "9999999999" } },
    );

    const res = await request(app).put(`${base}/verification`).set(auth).send({ verified: true });
    expect(res.status).toBe(409);
    expect((await Wallet.findById(wallet._id)).bankAccounts[0].isVerified).toBe(false);
  });

  it("doesn't record a lookup for details that changed during the provider call", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await walletWithAccount();
    const accountId = wallet.bankAccounts[0]._id;
    mockResolveAccount.mockImplementationOnce(async () => {
      await Wallet.updateOne(
        { _id: wallet._id, "bankAccounts._id": accountId },
        { $set: { "bankAccounts.$.accountNumber": "9999999999" } },
      );
      return { accountNumber: "0123456789", accountName: "SELLER ADA", bankCode: "058" };
    });

    const res = await request(app).post(`/api/admin/wallets/${wallet._id}/bank-accounts/${accountId}/resolve`).set(auth);

    expect(res.status).toBe(409);
    expect((await Wallet.findById(wallet._id)).bankAccounts[0].lastResolvedName).toBeUndefined();
  });

  it("reports a provider failure as 502 without verifying", async () => {
    const { auth } = await asAdmin();
    const { wallet } = await walletWithAccount();
    mockResolveAccount.mockRejectedValueOnce(new Error("Invalid account"));
    const res = await request(app)
      .post(`/api/admin/wallets/${wallet._id}/bank-accounts/${wallet.bankAccounts[0]._id}/resolve`)
      .set(auth);
    expect(res.status).toBe(502);
    expect((await Wallet.findById(wallet._id)).bankAccounts[0].isVerified).toBe(false);
  });

  it("counts the verification queue", async () => {
    const { auth } = await asAdmin();
    await walletWithAccount();
    await createTestUser({ status: "pending" });
    const res = await request(app).get("/api/admin/verifications").set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.users.pending).toBeGreaterThanOrEqual(1);
    expect(res.body.data.bankAccounts.unverified).toBe(1);
  });
});

describe("product takedowns", () => {
  const setup = async () => {
    const { auth } = await asAdmin();
    const seller = await createTestSeller();
    const product = await createTestProduct(seller.store._id, { slug: `takedown-${Date.now()}-${++keySeq}` });
    return { auth, seller, product };
  };

  it("hides the product and stops the seller unhiding it until restored", async () => {
    const { auth, seller, product } = await setup();

    const noReason = await request(app).put(`/api/admin/products/${product._id}/moderation`).set(auth).send({ hidden: true });
    expect(noReason.status).toBe(400);

    const down = await request(app)
      .put(`/api/admin/products/${product._id}/moderation`)
      .set(auth)
      .send({ hidden: true, reason: "Counterfeit" });
    expect(down.status).toBe(200);
    expect((await Product.findById(product._id)).status).toBe("hidden");

    const sellerUnhide = await request(app).put(`/api/product/${product._id}`).set(bearer(seller.token)).send({ status: "active" });
    expect(sellerUnhide.status).toBe(403);
    expect(sellerUnhide.body.message).toMatch(/Counterfeit/);

    const bulk = await request(app)
      .post("/api/product/bulk")
      .set(bearer(seller.token))
      .send({ action: "unhide", ids: [String(product._id)] });
    expect(bulk.status).toBe(403);

    const restored = await request(app).put(`/api/admin/products/${product._id}/moderation`).set(auth).send({ hidden: false });
    expect(restored.status).toBe(200);
    expect((await Product.findById(product._id)).status).toBe("active");

    const list = await request(app).get("/api/admin/products?moderated=true").set(auth);
    expect(list.body.data.products).toHaveLength(0);
  });

  it("keeps hidden products out of checkout", async () => {
    const { seller, product } = await setup();
    await Product.updateOne({ _id: product._id }, { $set: { status: "hidden" } });
    const { user, token } = await createTestUser();
    await setupCart(user._id, product._id, seller.store._id);

    const res = await request(app).post("/api/order/create").set(bearer(token)).send({
      paymentMethod: "card",
      deliveryMethod: "self_delivery",
      deliveryAddress: "123 Test Street, Lagos",
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no longer available/);
  });
});

describe("review moderation", () => {
  it("stores rating reports and recomputes the rider average when hidden", async () => {
    const { auth } = await asAdmin();
    const { user: rider } = await createTestUser({ role: ["dispatch"], activeRole: "dispatch" });
    await DispatchProfile.create({ user: rider._id, vehicleInfo: { type: "bicycle" } });
    const { user: buyer, token: buyerToken } = await createTestUser();
    const rating = await Rating.create({
      order: new mongoose.Types.ObjectId(),
      deliveryAgent: rider._id,
      customer: buyer._id,
      rating: 1,
      review: "Rude",
      breakdown: { punctuality: 1, communication: 1, handling: 1, professionalism: 1 },
    });
    expect((await DispatchProfile.findOne({ user: rider._id })).rating.totalReviews).toBe(1);

    const report = await request(app).post("/api/rating/report").set(bearer(buyerToken)).send({ ratingId: rating._id, reason: "Abusive" });
    expect(report.status).toBeLessThan(300);
    const reported = await Rating.findById(rating._id).lean();
    expect(reported.reports).toEqual([expect.objectContaining({ reason: "Abusive" })]);

    const listed = await request(app).get("/api/admin/reviews/rider?status=reported").set(auth);
    expect(listed.body.data.reviews.map((r) => r._id)).toEqual([String(rating._id)]);

    const hidden = await request(app).put(`/api/admin/reviews/rider/${rating._id}/status`).set(auth).send({ status: "hidden" });
    expect(hidden.status).toBe(200);
    const profile = await DispatchProfile.findOne({ user: rider._id });
    expect(profile.rating.totalReviews).toBe(0);
    expect(profile.rating.average).toBe(0);
  });

  it("404s an unknown review kind", async () => {
    const { auth } = await asAdmin();
    const res = await request(app).get("/api/admin/reviews/hotel").set(auth);
    expect(res.status).toBe(404);
  });
});

describe("category deletion", () => {
  it("refuses while products or subcategories remain, then deletes", async () => {
    const { auth } = await asAdmin();
    const { store } = await createTestSeller();
    const category = await Category.create({ name: `Doomed ${Date.now()}` });
    const product = await createTestProduct(store._id, { category: category._id, slug: `cat-${Date.now()}` });

    const refused = await request(app).delete("/api/product/category").set(auth).send({ id: category._id });
    expect(refused.status).toBe(409);
    expect(refused.body.data.productCount).toBe(1);
    expect(await Product.exists({ _id: product._id })).toBeTruthy();

    await Product.deleteOne({ _id: product._id });
    const deleted = await request(app).delete("/api/product/category").set(auth).send({ id: category._id });
    expect(deleted.status).toBe(200);

    const counts = await request(app).get("/api/admin/categories").set(auth);
    expect(counts.status).toBe(200);
  });
});

describe("account access", () => {
  it("no longer serves the user directory to anyone", async () => {
    expect((await request(app).get("/api/user/all-users")).status).toBe(401);
    const { token } = await createTestUser();
    expect((await request(app).get("/api/user/all-users").set(bearer(token))).status).toBe(403);
    const { auth } = await asAdmin();
    expect((await request(app).get("/api/user/all-users").set(auth)).status).toBe(200);
  });

  it("stops an admin deleting their own account", async () => {
    const { admin, auth } = await asAdmin();
    const res = await request(app).delete(`/api/user/delete/${admin._id}`).set(auth);
    expect(res.status).toBe(400);
  });
});
