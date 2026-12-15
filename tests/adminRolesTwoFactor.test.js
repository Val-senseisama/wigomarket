jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
const mockVerifyIdToken = jest.fn();
jest.mock("firebase-admin", () => ({
  apps: [],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn() },
  messaging: jest.fn(),
  auth: () => ({ verifyIdToken: mockVerifyIdToken }),
}));

const request = require("supertest");
const app = require("../app");
const User = require("../models/userModel");
const Session = require("../models/sessionModel");
const tf = require("../services/twoFactorService");
const { createTestUser } = require("./helpers");

const auth = (token) => ({ Authorization: `Bearer ${token}` });
const admin = (adminRole) =>
  createTestUser({ role: ["admin"], activeRole: "admin", ...(adminRole !== undefined && { adminRole }) });

afterEach(() => {
  delete process.env.ADMIN_REQUIRE_2FA;
});

describe("TOTP", () => {
  it("matches the RFC 6238 SHA-1 test vector", () => {
    const secret = tf.base32Encode(Buffer.from("12345678901234567890"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    // T = 59 s → step 1 → 94287082 (8 digits); 6 digits → 287082
    expect(tf.totp(secret, 1)).toBe("287082");
    expect(tf.matchStep(secret, "287082", -1, 59 * 1000)).toBe(1);
    expect(tf.matchStep(secret, "287082", 1, 59 * 1000)).toBeNull(); // already used
  });

  it("round-trips encrypted secrets", () => {
    const secret = tf.newSecret();
    expect(tf.decrypt(tf.encrypt(secret))).toBe(secret);
  });
});

describe("admin roles", () => {
  it("lets each role reach only its own areas", async () => {
    const { token: finance } = await admin("finance");
    const { token: moderator } = await admin("moderator");
    const { token: support } = await admin("support");

    expect((await request(app).get("/api/admin/wallets").set(auth(finance))).status).toBe(200);
    const denied = await request(app).get("/api/admin/wallets").set(auth(moderator));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("permission_denied");

    expect((await request(app).get("/api/admin/products").set(auth(moderator))).status).toBe(200);
    expect((await request(app).get("/api/admin/products").set(auth(finance))).status).toBe(403);

    expect((await request(app).get("/api/admin/support-requests").set(auth(support))).status).toBe(200);
    expect((await request(app).get("/api/admin/audit-logs").set(auth(support))).status).toBe(403);

    // Outside /api/admin too.
    expect((await request(app).post("/api/transactions/TXN_x/reverse").set(auth(support)).send({ reason: "x" })).status).toBe(403);
  });

  it("an admin with no adminRole only sees the overview", async () => {
    const { token, user } = await admin("super_admin");
    await User.updateOne({ _id: user._id }, { $unset: { adminRole: 1 } });
    expect((await request(app).get("/api/admin/overview").set(auth(token))).status).toBe(200);
    expect((await request(app).get("/api/admin/users").set(auth(token))).status).toBe(403);
  });

  it("only a super admin assigns roles, and admin needs an adminRole", async () => {
    const { token: superAdmin } = await admin("super_admin");
    const { token: finance } = await admin("finance");
    const { user: target } = await createTestUser();
    const put = (token, body) => request(app).put(`/api/admin/users/${target._id}/roles`).set(auth(token)).send(body);

    expect((await put(finance, { roles: ["buyer", "admin"], adminRole: "support" })).status).toBe(403);
    expect((await put(superAdmin, { roles: ["buyer", "admin"] })).status).toBe(400);
    expect((await put(superAdmin, { roles: ["buyer", "admin"], adminRole: "boss" })).status).toBe(400);

    const ok = await put(superAdmin, { roles: ["buyer", "admin"], adminRole: "support" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.adminRole).toBe("support");

    // Demotion signs them out everywhere.
    await Session.create({ user: target._id, tokenHash: `h-${Date.now()}`, expiresAt: new Date(Date.now() + 60000) });
    const demoted = await put(superAdmin, { roles: ["buyer"] });
    expect(demoted.body.data.adminRole).toBeNull();
    expect(await Session.countDocuments({ user: target._id, revokedAt: null })).toBe(0);
  });

  it("GET /api/user/me tells the portal what the admin may do", async () => {
    const { token } = await admin("moderator");
    const me = await request(app).get("/api/user/me").set(auth(token));
    expect(me.body.data.admin).toMatchObject({ adminRole: "moderator", twoFactorRequired: false });
    expect(me.body.data.admin.permissions).toContain("catalog.manage");
    expect(me.body.data.admin.permissions).not.toContain("finance.manage");
  });
});

describe("two-factor sign-in", () => {
  /** Turn 2FA on for a fresh user; returns the plain secret and recovery codes. */
  const withTwoFactor = async (overrides) => {
    const ctx = await createTestUser(overrides);
    const setup = await request(app).post("/api/user/2fa/setup").set(auth(ctx.token));
    expect(setup.status).toBe(200);
    const { secret, otpauthUrl } = setup.body.data;
    expect(otpauthUrl).toMatch(/^otpauth:\/\/totp\/WigoMarket/);

    const bad = await request(app)
      .post("/api/user/2fa/enable")
      .set(auth(ctx.token))
      .send({ code: "000000", password: ctx.rawPassword });
    expect(bad.status).toBe(400);

    const on = await request(app)
      .post("/api/user/2fa/enable")
      .set(auth(ctx.token))
      .send({ code: tf.totp(secret, tf.stepAt()), password: ctx.rawPassword });
    expect(on.status).toBe(200);
    expect(on.body.data.recoveryCodes).toHaveLength(10);

    const stored = await User.findById(ctx.user._id).lean();
    expect(stored.twoFactorEnabled).toBe(true);
    expect(stored.twoFactor.secret).not.toContain(secret);
    expect(stored.twoFactor.recoveryCodes).not.toContain(on.body.data.recoveryCodes[0]);
    return { ...ctx, secret, recoveryCodes: on.body.data.recoveryCodes };
  };

  const login = (user, password) => request(app).post("/api/user/login").send({ email: user.email, password });

  it("login answers with a challenge, and a code (once) finishes it", async () => {
    const { user, rawPassword, secret } = await withTwoFactor();
    const first = await login(user, rawPassword);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ twoFactorRequired: true });
    expect(first.body.token).toBeUndefined();

    // A code used to enable cannot be replayed; use the next step's code.
    const code = tf.totp(secret, tf.stepAt() + 1);
    const done = await request(app).post("/api/user/2fa/verify").send({ challenge: first.body.challenge, code });
    expect(done.status).toBe(200);
    expect(done.body.token).toBeTruthy();
    expect((await request(app).get("/api/user/me").set(auth(done.body.token))).status).toBe(200);

    const again = await login(user, rawPassword);
    const replay = await request(app).post("/api/user/2fa/verify").send({ challenge: again.body.challenge, code });
    expect(replay.status).toBe(401);
  });

  it("a recovery code works once", async () => {
    const { user, rawPassword, recoveryCodes } = await withTwoFactor();
    const c1 = await login(user, rawPassword);
    const ok = await request(app).post("/api/user/2fa/verify").send({ challenge: c1.body.challenge, recoveryCode: recoveryCodes[0] });
    expect(ok.status).toBe(200);
    expect(ok.body.remainingRecoveryCodes).toBe(9);

    const c2 = await login(user, rawPassword);
    const reused = await request(app).post("/api/user/2fa/verify").send({ challenge: c2.body.challenge, recoveryCode: recoveryCodes[0] });
    expect(reused.status).toBe(401);
  });

  it("rejects an access token or garbage as a challenge", async () => {
    const { token } = await withTwoFactor();
    const res = await request(app).post("/api/user/2fa/verify").send({ challenge: token, code: "123456" });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("challenge_expired");
  });

  it("Google sign-in also stops at the challenge", async () => {
    const { user } = await withTwoFactor();
    mockVerifyIdToken.mockResolvedValue({ uid: "g-uid", email: user.email, email_verified: true });
    const res = await request(app).post("/api/user/google-auth").send({ idToken: "x" });
    expect(res.status).toBe(200);
    expect(res.body.twoFactorRequired).toBe(true);
    expect(res.body.data?.token).toBeUndefined();
  });

  it("turning it off needs the password and a code", async () => {
    const { token, rawPassword, secret, user } = await withTwoFactor();
    const code = tf.totp(secret, tf.stepAt() + 1);
    expect((await request(app).post("/api/user/2fa/disable").set(auth(token)).send({ code, password: "wrong" })).status).toBe(401);
    const off = await request(app).post("/api/user/2fa/disable").set(auth(token)).send({ code, password: rawPassword });
    expect(off.status).toBe(200);
    expect((await login(user, rawPassword)).body.token).toBeTruthy();
  });

  it("enabling signs out every other device", async () => {
    const { user, rawPassword } = await createTestUser();
    const other = await Session.create({ user: user._id, tokenHash: `o-${Date.now()}`, expiresAt: new Date(Date.now() + 60000) });
    const { token } = { token: await require("./helpers").makeToken(user._id) };
    const setup = await request(app).post("/api/user/2fa/setup").set(auth(token));
    await request(app)
      .post("/api/user/2fa/enable")
      .set(auth(token))
      .send({ code: tf.totp(setup.body.data.secret, tf.stepAt()), password: rawPassword });
    expect((await Session.findById(other._id)).revokedAt).toBeTruthy();
  });

  it("enabling needs the password, so a stolen session can't turn it on", async () => {
    const { token } = await createTestUser();
    const setup = await request(app).post("/api/user/2fa/setup").set(auth(token));
    const code = tf.totp(setup.body.data.secret, tf.stepAt());
    for (const body of [{ code }, { code, password: "wrong" }]) {
      const res = await request(app).post("/api/user/2fa/enable").set(auth(token)).send(body);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("reauth_failed");
    }
  });

  it("Google-only accounts confirm enabling with a fresh Google sign-in", async () => {
    const { user, token } = await createTestUser({ firebaseUid: `g-${Date.now()}` });
    await User.updateOne({ _id: user._id }, { $unset: { password: 1 } });
    const setup = await request(app).post("/api/user/2fa/setup").set(auth(token));
    const code = tf.totp(setup.body.data.secret, tf.stepAt());
    const now = Math.floor(Date.now() / 1000);

    mockVerifyIdToken.mockResolvedValueOnce({ uid: user.firebaseUid, auth_time: now - 3600 });
    const stale = await request(app).post("/api/user/2fa/enable").set(auth(token)).send({ code, idToken: "t" });
    expect(stale.status).toBe(401);

    mockVerifyIdToken.mockResolvedValueOnce({ uid: "someone-else", auth_time: now });
    const wrongAccount = await request(app).post("/api/user/2fa/enable").set(auth(token)).send({ code, idToken: "t" });
    expect(wrongAccount.status).toBe(401);

    mockVerifyIdToken.mockResolvedValueOnce({ uid: user.firebaseUid, auth_time: now });
    const ok = await request(app).post("/api/user/2fa/enable").set(auth(token)).send({ code, idToken: "t" });
    expect(ok.status).toBe(200);
  });

  it("a challenge works once, only while it is the latest", async () => {
    const { user, rawPassword, secret } = await withTwoFactor();
    const c1 = await login(user, rawPassword);
    const c2 = await login(user, rawPassword);
    const code = tf.totp(secret, tf.stepAt() + 1);
    const old = await request(app).post("/api/user/2fa/verify").send({ challenge: c1.body.challenge, code });
    expect(old.status).toBe(401);
    expect(old.body.code).toBe("challenge_expired");

    expect((await request(app).post("/api/user/2fa/verify").send({ challenge: c2.body.challenge, code })).status).toBe(200);
    const reused = await request(app)
      .post("/api/user/2fa/verify")
      .send({ challenge: c2.body.challenge, code: tf.totp(secret, tf.stepAt() + 2) });
    expect(reused.status).toBe(401);
    expect(reused.body.code).toBe("challenge_expired");
  });

  it("a password change kills a pending challenge", async () => {
    const { user, rawPassword, secret } = await withTwoFactor();
    const c = await login(user, rawPassword);
    await User.updateOne({ _id: user._id }, { passwordChangedAt: new Date(Date.now() + 2000) });
    const res = await request(app)
      .post("/api/user/2fa/verify")
      .send({ challenge: c.body.challenge, code: tf.totp(secret, tf.stepAt() + 1) });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("challenge_expired");
  });

  it("a challenge is burned after too many wrong codes", async () => {
    const { user, rawPassword, recoveryCodes } = await withTwoFactor();
    const c = await login(user, rawPassword);
    for (let i = 0; i < tf.CHALLENGE_MAX_ATTEMPTS; i++) {
      const wrong = await request(app).post("/api/user/2fa/verify").send({ challenge: c.body.challenge, recoveryCode: `nope-${i}` });
      expect(wrong.body.code).toBe("invalid_code");
    }
    const right = await request(app).post("/api/user/2fa/verify").send({ challenge: c.body.challenge, recoveryCode: recoveryCodes[0] });
    expect(right.status).toBe(401);
    expect(right.body.code).toBe("challenge_expired");
  });

  it("admin endpoints require it when ADMIN_REQUIRE_2FA is on", async () => {
    process.env.ADMIN_REQUIRE_2FA = "true";
    const plain = await admin("super_admin");
    const blocked = await request(app).get("/api/admin/overview").set(auth(plain.token));
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("2fa_setup_required");

    const secured = await withTwoFactor({ role: ["admin"], activeRole: "admin", adminRole: "super_admin" });
    expect((await request(app).get("/api/admin/overview").set(auth(secured.token))).status).toBe(200);
  });
});

describe("acting on admin accounts", () => {
  it("only a super admin can block, change the status of, or delete another admin", async () => {
    const support = await admin("support");
    const boss = await admin("super_admin");
    const target = await admin("finance");
    const buyer = await createTestUser();

    const as = (t) => auth(t.token);
    expect((await request(app).put(`/api/user/block-user/${target.user._id}`).set(as(support))).status).toBe(403);
    expect((await request(app).put(`/api/user/unblock-user/${target.user._id}`).set(as(support))).status).toBe(403);
    expect((await request(app).delete(`/api/user/delete/${target.user._id}`).set(as(support))).status).toBe(403);
    const status = await request(app).put(`/api/admin/users/${target.user._id}/status`).set(as(support)).send({ status: "blocked" });
    expect(status.status).toBe(403);
    expect((await User.findById(target.user._id).lean()).isBlocked).toBe(false);

    // Support can still act on ordinary accounts; a super admin on admins.
    expect((await request(app).put(`/api/user/block-user/${buyer.user._id}`).set(as(support))).status).toBe(200);
    const byBoss = await request(app).put(`/api/admin/users/${target.user._id}/status`).set(as(boss)).send({ status: "blocked" });
    expect(byBoss.status).toBe(200);
  });
});
