jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));

const request = require("supertest");
const app = require("../app");
const Store = require("../models/storeModel");
const monnify = require("../services/payments/monnifyProvider");
const { createTestSeller } = require("./helpers");

afterEach(() => jest.restoreAllMocks());

const post = (token, body) =>
  request(app).post("/api/store/bank-details").set("Authorization", `Bearer ${token}`).send(body);

describe("POST /api/store/bank-details", () => {
  it("keeps leading zeros and stores the bank's account name", async () => {
    const { token, store } = await createTestSeller();
    jest.spyOn(monnify, "resolveAccount").mockResolvedValue({ accountNumber: "0123456789", accountName: "ADA OBI", bankCode: "044" });

    const res = await post(token, { bankName: "Access Bank", accountNumber: "0123456789", bankCode: "044", accountName: "Someone Else" });
    expect(res.status).toBe(200);
    expect(res.body.bankDetails).toEqual({ accountName: "ADA OBI", accountNumber: "0123456789", bankCode: "044", bankName: "Access Bank" });

    const fresh = await Store.findById(store._id).lean();
    expect(fresh.bankDetails.accountNumber).toBe("0123456789");
    expect(fresh.bankDetails.bankCode).toBe("044");
  });

  it("rejects malformed numbers with 400, before asking the bank", async () => {
    const { token } = await createTestSeller();
    const resolve = jest.spyOn(monnify, "resolveAccount");
    expect((await post(token, { bankName: "GTBank", accountNumber: "12345", bankCode: "058" })).status).toBe(400);
    expect((await post(token, { bankName: "GTBank", accountNumber: "0123456789", bankCode: "ab" })).status).toBe(400);
    expect((await post(token, { accountNumber: "0123456789", bankCode: "058" })).status).toBe(400);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("answers 400 when the bank cannot confirm the account", async () => {
    const { token, store } = await createTestSeller();
    jest.spyOn(monnify, "resolveAccount").mockRejectedValue(new Error("not found"));
    const res = await post(token, { bankName: "GTBank", accountNumber: "0123456789", bankCode: "058" });
    expect(res.status).toBe(400);
    expect((await Store.findById(store._id).lean()).bankDetails?.accountNumber).toBeUndefined();
  });
});
