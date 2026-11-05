jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));

const request = require("supertest");
const app = require("../app");
const AuditLog = require("../models/auditLogModel");
const { createTestUser } = require("./helpers");

const adminAuth = async () => {
  const { token } = await createTestUser({ role: ["admin"], activeRole: "admin" });
  return { Authorization: `Bearer ${token}` };
};

describe("GET /api/admin/audit-logs/summary", () => {
  // /audit-logs/:id used to be registered first, so "summary" was cast to an
  // ObjectId and the endpoint always failed.
  it("returns the 30-day aggregates instead of being captured by /:id", async () => {
    const auth = await adminAuth();
    await AuditLog.create([
      { action: "admin.store.status_changed", resource: { type: "store" }, status: "success" },
      { action: "admin.store.status_changed", resource: { type: "store" }, status: "success" },
      { action: "admin.user.status_changed", resource: { type: "user" }, status: "failed" },
    ]);

    const res = await request(app).get("/api/admin/audit-logs/summary").set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data.period).toBe("last_30_days");
    expect(res.body.data.byAction).toEqual(
      expect.arrayContaining([
        { _id: "admin.store.status_changed", count: 2 },
        { _id: "admin.user.status_changed", count: 1 },
      ]),
    );
    expect(res.body.data.byResource).toEqual(
      expect.arrayContaining([
        { _id: "store", count: 2 },
        { _id: "user", count: 1 },
      ]),
    );
  });

  it("still serves a single entry by id", async () => {
    const auth = await adminAuth();
    const log = await AuditLog.create({ action: "admin.user.roles_updated", resource: { type: "user" } });

    const res = await request(app).get(`/api/admin/audit-logs/${log._id}`).set(auth);

    expect(res.status).toBe(200);
    expect(res.body.data.action).toBe("admin.user.roles_updated");
  });
});
