jest.mock("../controllers/emailController", () => jest.fn().mockResolvedValue({}));
jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: { send: jest.fn().mockResolvedValue({ data: {}, error: null }) },
  })),
}));
const mockVerifyIdToken = jest.fn();
jest.mock("firebase-admin", () => ({
  apps: [],
  initializeApp: jest.fn(),
  credential: { cert: jest.fn() },
  messaging: jest.fn(),
  auth: () => ({ verifyIdToken: mockVerifyIdToken }),
}));

const request = require("supertest");
const jwt = require("jsonwebtoken");
const app = require("../app");
const sendEmail = require("../controllers/emailController");
const User = require("../models/userModel");
const Token = require("../models/tokensModel");
const Session = require("../models/sessionModel");
const { ROTATION_GRACE_MS } = require("../services/sessionService");
const { closeRevokedSockets } = require("../websocket/sessionRevalidation");
const { createTestUser } = require("./helpers");

const getMe = (token) => request(app).get("/api/user/me").set("Authorization", `Bearer ${token}`);
const login = (email, password) => request(app).post("/api/user/login").send({ email, password });
const refresh = (refreshToken) => request(app).post("/api/user/refresh").send({ refreshToken });

/** The 6-digit code in the most recent email sent to this address. */
const lastCodeSentTo = (email) => {
  const calls = sendEmail.mock.calls.filter(([msg]) => msg.to === email && /\d{6}/.test(msg.text || ""));
  return calls.length ? calls[calls.length - 1][0].text.match(/(\d{6})/)[1] : null;
};

const signedIn = async (overrides) => {
  const { user, rawPassword } = await createTestUser(overrides);
  // Only the sessions this test signs in with.
  await Session.deleteMany({ user: user._id });
  const res = await login(user.email, rawPassword);
  expect(res.status).toBe(200);
  return { user, rawPassword, ...res.body };
};

beforeEach(() => {
  sendEmail.mockClear();
  mockVerifyIdToken.mockReset();
});

describe("Access and refresh tokens", () => {
  it("a refresh token is not accepted as an access token", async () => {
    const { refreshToken } = await signedIn();
    expect((await getMe(refreshToken)).status).toBe(401);
  });

  it("a token without a session (the old format) is refused", async () => {
    const { user } = await createTestUser();
    const legacy = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "1d" });
    expect((await getMe(legacy)).status).toBe(401);
  });

  it("refresh rotates: the new pair works, the old refresh token is retired", async () => {
    const first = await signedIn();
    const res = await refresh(first.refreshToken);
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.refreshToken).toBeTruthy();
    expect(res.body.refreshToken).not.toBe(first.refreshToken);
    expect((await getMe(res.body.token)).status).toBe(200);

    // The next refresh must use the new token.
    const again = await refresh(res.body.refreshToken);
    expect(again.status).toBe(200);
  });

  it("a duplicate refresh within the grace window gets an access token only", async () => {
    const first = await signedIn();
    const a = await refresh(first.refreshToken);
    const b = await refresh(first.refreshToken);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.refreshToken).toBeNull();
    expect((await getMe(b.body.token)).status).toBe(200);
    // The rotated token still works.
    expect((await refresh(a.body.refreshToken)).status).toBe(200);
  });

  it("re-using a retired refresh token after the grace window revokes the session", async () => {
    const first = await signedIn();
    const rotated = await refresh(first.refreshToken);
    await Session.updateMany({}, { $set: { rotatedAt: new Date(Date.now() - ROTATION_GRACE_MS - 1000) } });

    const replay = await refresh(first.refreshToken);
    expect(replay.status).toBe(403);
    expect(replay.body.code).toBe("refresh_token_reused");

    // The thief and the owner are both out.
    expect((await refresh(rotated.body.refreshToken)).status).toBe(403);
    expect((await getMe(rotated.body.token)).status).toBe(401);
  });

  it("refresh refuses a blocked account and ends its session", async () => {
    const { user, refreshToken } = await signedIn();
    await User.updateOne({ _id: user._id }, { isBlocked: true });
    const res = await refresh(refreshToken);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("account_blocked");
    expect(await Session.countDocuments({ user: user._id, revokedAt: null })).toBe(0);
  });

  it("refresh without a token is 401, with an unknown one 403", async () => {
    expect((await request(app).post("/api/user/refresh").send({})).status).toBe(401);
    expect((await refresh("not-a-real-token")).status).toBe(403);
  });
});

describe("Logout and devices", () => {
  it("POST /logout with the refresh token kills that device's access token too", async () => {
    const s = await signedIn();
    const res = await request(app).post("/api/user/logout").send({ refreshToken: s.refreshToken });
    expect(res.status).toBe(204);
    expect((await getMe(s.token)).status).toBe(401);
    expect((await refresh(s.refreshToken)).status).toBe(403);
  });

  it("logout with only the Bearer token signs that session out", async () => {
    const s = await signedIn();
    const res = await request(app).post("/api/user/logout").set("Authorization", `Bearer ${s.token}`);
    expect(res.status).toBe(204);
    expect((await getMe(s.token)).status).toBe(401);
  });

  it("logout leaves the user's other devices signed in", async () => {
    const phone = await signedIn();
    const laptop = await login(phone.user.email, phone.rawPassword);
    await request(app).post("/api/user/logout").send({ refreshToken: phone.refreshToken });
    expect((await getMe(laptop.body.token)).status).toBe(200);
  });

  it("logout with nothing to revoke is still 204", async () => {
    expect((await request(app).post("/api/user/logout")).status).toBe(204);
    expect((await request(app).get("/api/user/logout")).status).toBe(204);
  });

  it("lists devices, marks the current one, and revokes another", async () => {
    const phone = await signedIn();
    const laptop = await login(phone.user.email, phone.rawPassword);

    const list = await request(app).get("/api/user/sessions").set("Authorization", `Bearer ${phone.token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data.filter((s) => s.current)).toHaveLength(1);
    expect(list.body.data[0]).not.toHaveProperty("tokenHash");

    const other = list.body.data.find((s) => !s.current);
    const del = await request(app)
      .delete(`/api/user/sessions/${other._id}`)
      .set("Authorization", `Bearer ${phone.token}`);
    expect(del.status).toBe(200);
    expect((await getMe(laptop.body.token)).status).toBe(401);
    expect((await getMe(phone.token)).status).toBe(200);
  });

  it("cannot revoke another user's session", async () => {
    const mine = await signedIn();
    const theirs = await signedIn();
    const theirSession = await Session.findOne({ user: theirs.user._id });
    const res = await request(app)
      .delete(`/api/user/sessions/${theirSession._id}`)
      .set("Authorization", `Bearer ${mine.token}`);
    expect(res.status).toBe(404);
    expect((await getMe(theirs.token)).status).toBe(200);
  });

  it("DELETE /sessions signs out every other device", async () => {
    const phone = await signedIn();
    const laptop = await login(phone.user.email, phone.rawPassword);
    const tablet = await login(phone.user.email, phone.rawPassword);

    const res = await request(app).delete("/api/user/sessions").set("Authorization", `Bearer ${phone.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.revoked).toBe(2);
    expect((await getMe(phone.token)).status).toBe(200);
    expect((await getMe(laptop.body.token)).status).toBe(401);
    expect((await getMe(tablet.body.token)).status).toBe(401);
  });

  it("blocking a user signs out every device", async () => {
    const target = await signedIn();
    const { token: adminToken } = await createTestUser({ role: ["admin"], activeRole: "admin" });
    const res = await request(app)
      .put(`/api/user/block-user/${target.user._id}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(await Session.countDocuments({ user: target.user._id, revokedAt: null })).toBe(0);
  });

  it("an open WebSocket on a revoked session is closed on the next re-check", async () => {
    const s = await signedIn();
    const sid = jwt.decode(s.token).sid;
    const ws = { OPEN: 1, readyState: 1, session: { userId: s.user._id, sid, iat: jwt.decode(s.token).iat }, close: jest.fn() };

    expect(await closeRevokedSockets([ws])).toBe(0);
    await request(app).post("/api/user/logout").send({ refreshToken: s.refreshToken });
    expect(await closeRevokedSockets([ws])).toBe(1);
    expect(ws.close).toHaveBeenCalledWith(1008, expect.any(String));
  });
});

describe("Login", () => {
  it("is case-insensitive on email", async () => {
    const { user, rawPassword } = await createTestUser();
    const res = await login(user.email.toUpperCase(), rawPassword);
    expect(res.status).toBe(200);
  });

  it("refuses an unverified account with email_unverified and no tokens", async () => {
    const { user, rawPassword } = await createTestUser({ status: "pending" });
    const res = await login(user.email, rawPassword);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("email_unverified");
    expect(res.body.token).toBeUndefined();
  });

  it("rate limits repeated failures for one email", async () => {
    const { user } = await createTestUser();
    let last;
    for (let i = 0; i < 11; i += 1) last = await login(user.email, "wrong-password");
    expect(last.status).toBe(429);
  });
});

describe("Sign-up verification", () => {
  const register = (body) =>
    request(app)
      .post("/api/user/register/seller")
      .send({ mobile: `080${String(Date.now()).slice(-8)}`, password: "SecurePass1", gender: "female", ...body });

  it("never returns the code, stores only its hash, and the emailed code verifies", async () => {
    const res = await register({ email: "New.Seller@Example.com" });
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/verificationCode/);
    expect(res.body.data.user.email).toBe("new.seller@example.com");

    const code = lastCodeSentTo("new.seller@example.com");
    expect(code).toMatch(/^\d{6}$/);
    const stored = await Token.findOne({ email: "new.seller@example.com" });
    expect(stored.code).not.toBe(code);
    expect(stored.purpose).toBe("verify_email");

    const verify = await request(app).post("/api/user/verify").send({ email: "NEW.SELLER@example.com", code, password: "SecurePass1" });
    expect(verify.status).toBe(200);
    expect(verify.body.refreshToken).toBeTruthy();
    expect((await getMe(verify.body.token)).status).toBe(200);
    expect((await User.findOne({ email: "new.seller@example.com" })).status).toBe("active");
  });

  it("five wrong codes destroy the code", async () => {
    await register({ email: "guess@example.com" });
    const code = lastCodeSentTo("guess@example.com");
    const wrong = code === "000000" ? "111111" : "000000";

    for (let i = 0; i < 4; i += 1) {
      const r = await request(app).post("/api/user/verify").send({ email: "guess@example.com", code: wrong, password: "SecurePass1" });
      expect(r.body.code).toBe("invalid");
    }
    const fifth = await request(app).post("/api/user/verify").send({ email: "guess@example.com", code: wrong, password: "SecurePass1" });
    expect(fifth.body.code).toBe("too_many_attempts");

    const right = await request(app).post("/api/user/verify").send({ email: "guess@example.com", code, password: "SecurePass1" });
    expect(right.status).toBe(400);
    expect((await User.findOne({ email: "guess@example.com" })).status).toBe("pending");
  });

  it("a password-reset code cannot verify a sign-up", async () => {
    await register({ email: "mixed@example.com" });
    await Token.deleteMany({ email: "mixed@example.com" });
    await request(app).post("/api/user/forgot-password-token").send({ email: "mixed@example.com" });
    const resetCode = lastCodeSentTo("mixed@example.com");

    const res = await request(app).post("/api/user/verify").send({ email: "mixed@example.com", code: resetCode, password: "SecurePass1" });
    expect(res.status).toBe(400);
  });

  it("resend-verification issues a new code after the cooldown, and answers generically", async () => {
    await register({ email: "resend@example.com" });
    const first = lastCodeSentTo("resend@example.com");

    // Inside the one-minute cooldown nothing is sent.
    sendEmail.mockClear();
    const tooSoon = await request(app).post("/api/user/resend-verification").send({ email: "resend@example.com" });
    expect(tooSoon.status).toBe(200);
    expect(lastCodeSentTo("resend@example.com")).toBeNull();

    await Token.updateOne({ email: "resend@example.com" }, { createdAt: new Date(Date.now() - 2 * 60 * 1000) });
    const res = await request(app).post("/api/user/resend-verification").send({ email: "resend@example.com" });
    expect(res.status).toBe(200);
    const second = lastCodeSentTo("resend@example.com");
    expect(second).toMatch(/^\d{6}$/);

    if (second !== first) {
      const old = await request(app).post("/api/user/verify").send({ email: "resend@example.com", code: first, password: "SecurePass1" });
      expect(old.status).toBe(400);
    }
    const ok = await request(app).post("/api/user/verify").send({ email: "resend@example.com", code: second, password: "SecurePass1" });
    expect(ok.status).toBe(200);

    const unknown = await request(app).post("/api/user/resend-verification").send({ email: "nobody@example.com" });
    expect(unknown.status).toBe(200);
    expect(unknown.body.message).toBe(res.body.message);
  });

  it("the emailed code alone cannot activate an account someone else signed up with", async () => {
    // A stranger signs up with the owner's email and a password of their own.
    await register({ email: "owner@example.com", password: "StrangerPass1" });
    const code = lastCodeSentTo("owner@example.com");

    // The owner has the code but not the stranger's password.
    const res = await request(app)
      .post("/api/user/verify")
      .send({ email: "owner@example.com", code, password: "OwnerGuess1" });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("password_mismatch");
    expect((await User.findOne({ email: "owner@example.com" })).status).toBe("pending");

    const missing = await request(app).post("/api/user/verify").send({ email: "owner@example.com", code });
    expect(missing.status).toBe(400);

    // Recovery: reset the password, get a new code, verify with both.
    await Token.deleteMany({ email: "owner@example.com" });
    await request(app).post("/api/user/forgot-password-token").send({ email: "owner@example.com" });
    const resetCode = lastCodeSentTo("owner@example.com");
    const step2 = await request(app).post("/api/user/verify-reset-token").send({ email: "owner@example.com", code: resetCode });
    await request(app)
      .put("/api/user/reset-password")
      .send({ email: "owner@example.com", password: "OwnerPass1", resetSession: step2.body.resetSession });

    await Token.updateOne({ email: "owner@example.com" }, { createdAt: new Date(Date.now() - 2 * 60 * 1000) });
    await request(app).post("/api/user/resend-verification").send({ email: "owner@example.com" });
    const newCode = lastCodeSentTo("owner@example.com");
    const ok = await request(app)
      .post("/api/user/verify")
      .send({ email: "owner@example.com", code: newCode, password: "OwnerPass1" });
    expect(ok.status).toBe(200);
    // The stranger's password is dead.
    expect((await login("owner@example.com", "StrangerPass1")).status).toBe(401);
  });

  it("verification does not reactivate a blocked account", async () => {
    await register({ email: "blocked@example.com" });
    const code = lastCodeSentTo("blocked@example.com");
    await User.updateOne({ email: "blocked@example.com" }, { isBlocked: true });
    const res = await request(app).post("/api/user/verify").send({ email: "blocked@example.com", code, password: "SecurePass1" });
    expect(res.status).toBe(403);
  });

  it("rejects a short password with 400", async () => {
    const res = await register({ email: "short@example.com", password: "123" });
    expect(res.status).toBe(400);
  });
});

describe("Password reset codes", () => {
  it("reset code: wrong guesses are capped, the right one returns a resetSession", async () => {
    const { user } = await createTestUser();
    await request(app).post("/api/user/forgot-password-token").send({ email: user.email });
    const code = lastCodeSentTo(user.email);
    expect(code).toMatch(/^\d{6}$/);

    const wrong = code === "000000" ? "111111" : "000000";
    const miss = await request(app).post("/api/user/verify-reset-token").send({ email: user.email, code: wrong });
    expect(miss.status).toBe(400);
    expect((await Token.findOne({ email: user.email })).attempts).toBe(1);

    const hit = await request(app).post("/api/user/verify-reset-token").send({ email: user.email, code });
    expect(hit.status).toBe(200);
    expect(hit.body.resetSession).toBeTruthy();

    // The code is spent.
    const replay = await request(app).post("/api/user/verify-reset-token").send({ email: user.email, code });
    expect(replay.status).toBe(400);
  });
});

describe("Google sign-in", () => {
  it("refuses to link an existing account when the Google email is unverified", async () => {
    const { user } = await createTestUser();
    mockVerifyIdToken.mockResolvedValue({ uid: "attacker-uid", email: user.email, email_verified: false });

    const res = await request(app).post("/api/user/google-auth").send({ idToken: "x" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("email_unverified");
    expect((await User.findById(user._id)).firebaseUid).toBeUndefined();
  });

  it("links a verified Google email, activates a pending account and starts a session", async () => {
    const { user } = await createTestUser({ status: "pending" });
    mockVerifyIdToken.mockResolvedValue({ uid: "real-uid", email: user.email.toUpperCase(), email_verified: true });

    const res = await request(app).post("/api/user/google-auth").send({ idToken: "x" });
    expect(res.status).toBe(200);
    expect(res.body.data.refreshToken).toBeTruthy();
    expect((await getMe(res.body.data.token)).status).toBe(200);
    const fresh = await User.findById(user._id);
    expect(fresh.firebaseUid).toBe("real-uid");
    expect(fresh.status).toBe("active");
  });

  it("linking a pending account discards the password and profile someone else may have set", async () => {
    // An attacker signs up with the victim's email and a password they know.
    const { user, rawPassword } = await createTestUser({
      status: "pending",
      role: ["seller"],
      activeRole: "seller",
      city: "Attacker City",
    });
    mockVerifyIdToken.mockResolvedValue({ uid: "victim-uid", email: user.email, email_verified: true, name: "Victim" });

    const res = await request(app).post("/api/user/google-auth").send({ idToken: "x" });
    expect(res.status).toBe(200);

    const fresh = await User.findById(user._id);
    expect(fresh.status).toBe("active");
    expect(fresh.password).toBeFalsy();
    expect(fresh.mobile).toBeUndefined();
    expect(fresh.role).toEqual(["buyer"]);
    expect(fresh.city).toBe("");
    expect(fresh.fullName).toBe("Victim");

    // The attacker's password no longer signs in.
    expect((await login(user.email, rawPassword)).status).toBe(401);
    // Sessions opened before the link are gone; the Google session works.
    expect(await Session.countDocuments({ user: user._id, revokedAt: null })).toBe(1);
  });

  it("linking an active account keeps its password and profile", async () => {
    const { user, rawPassword } = await createTestUser({ city: "Lagos" });
    mockVerifyIdToken.mockResolvedValue({ uid: "owner-uid", email: user.email, email_verified: true });

    expect((await request(app).post("/api/user/google-auth").send({ idToken: "x" })).status).toBe(200);
    expect((await login(user.email, rawPassword)).status).toBe(200);
    expect((await User.findById(user._id)).city).toBe("Lagos");
  });

  it("an invalid ID token is 401 without internal details", async () => {
    mockVerifyIdToken.mockRejectedValue(new Error("Firebase internals"));
    const res = await request(app).post("/api/user/google-auth").send({ idToken: "x" });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toMatch(/internals/);
  });
});
