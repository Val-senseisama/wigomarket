/**
 * @file sessionService.js
 * @description Sign-in sessions: one per device, refresh tokens that rotate on
 * every use, and access tokens bound to a live session.
 *
 * Tokens:
 *   - Access token: JWT { id, sid, typ: "access" }, 1 day. Accepted only while
 *     its session (sid) is live — see isSessionLive / authMiddleware.
 *   - Refresh token: 32 random bytes (base64url), opaque. Only its SHA-256 is
 *     stored (models/sessionModel). It is not a JWT, so it can never be
 *     presented as an access token.
 *
 * Rotation and replay: every refresh replaces the refresh token. Presenting
 * the one just replaced within ROTATION_GRACE_MS is a client's concurrent
 * refresh and returns an access token only; presenting it later means two
 * parties hold the token, so the session is revoked.
 */
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Session = require("../models/sessionModel");
const User = require("../models/userModel");
const audit = require("./auditService");

const ACCESS_TOKEN_TTL_S = 24 * 60 * 60; // 1 day
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days, sliding
const ROTATION_GRACE_MS = 30 * 1000;
const COOKIE_NAME = "refreshToken";

class SessionError extends Error {
  constructor(statusCode, message, code) {
    super(message);
    this.name = "SessionError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const hashToken = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const newRefreshToken = () => crypto.randomBytes(32).toString("base64url");

/**
 * Issued-at for a new access token: now, but never before the last password
 * change. passwordChangedAt is stamped at the start of the next second
 * (userModel pre-save), so a token minted right after a change would
 * otherwise look older than it and be refused.
 */
const accessIat = (user) => {
  const now = Math.floor(Date.now() / 1000);
  const changed = user?.passwordChangedAt
    ? Math.floor(new Date(user.passwordChangedAt).getTime() / 1000)
    : 0;
  return Math.max(now, changed);
};

/**
 * @param {*} userId
 * @param {*} sessionId
 * @param {number} [iat] seconds; defaults to now
 * @returns {{ token: string, tokenExpiresAt: string }}
 */
const signAccessToken = (userId, sessionId, iat = Math.floor(Date.now() / 1000)) => {
  const token = jwt.sign(
    { id: String(userId), sid: String(sessionId), typ: "access", iat, exp: iat + ACCESS_TOKEN_TTL_S },
    process.env.JWT_SECRET,
  );
  return { token, tokenExpiresAt: new Date((iat + ACCESS_TOKEN_TTL_S) * 1000).toISOString() };
};

/**
 * Verify an access token's signature, expiry and shape. Throws on anything
 * else — including a refresh token or a token from before sessions existed.
 * Does NOT check the session is still live; see isSessionLive.
 */
const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  if (
    decoded?.typ !== "access" ||
    !mongoose.isValidObjectId(decoded.id) ||
    !mongoose.isValidObjectId(decoded.sid)
  ) {
    throw new jwt.JsonWebTokenError("Not an access token");
  }
  return decoded;
};

const liveFilter = () => ({ revokedAt: null, expiresAt: { $gt: new Date() } });

/** True while the session exists, belongs to the user and is not revoked or expired. */
const isSessionLive = async (sessionId, userId) =>
  Boolean(await Session.exists({ _id: sessionId, user: userId, ...liveFilter() }));

/** Which of these session ids are still live. One query. */
const liveSessionIds = async (sessionIds) => {
  if (!sessionIds.length) return new Set();
  const rows = await Session.find({ _id: { $in: sessionIds }, ...liveFilter() }).select("_id").lean();
  return new Set(rows.map((r) => String(r._id)));
};

const clientInfo = (req) => ({
  userAgent: String(req?.headers?.["user-agent"] || "").slice(0, 512) || undefined,
  // req.ip honours `trust proxy` (app.js); the raw X-Forwarded-For is client-controlled.
  ip: String(req?.ip || "").slice(0, 64) || undefined,
});

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: "Strict",
  secure: process.env.NODE_ENV === "production",
  path: "/api/user",
});

const setRefreshCookie = (res, refreshToken) =>
  res?.cookie?.(COOKIE_NAME, refreshToken, { ...cookieOptions(), maxAge: REFRESH_TOKEN_TTL_MS });

const clearRefreshCookie = (res) => {
  res?.clearCookie?.(COOKIE_NAME, cookieOptions());
  // Cookies set before the path was scoped to /api/user.
  res?.clearCookie?.(COOKIE_NAME, { httpOnly: true, sameSite: "Strict", secure: process.env.NODE_ENV === "production" });
};

/**
 * Sign a user in on a new device: create the session, set the refresh cookie
 * for web clients and return the pair (mobile clients store the refresh token
 * from the body).
 *
 * @returns {Promise<{ token, refreshToken, tokenExpiresAt, sessionId }>}
 */
const startSession = async (res, user, req) => {
  const refreshToken = newRefreshToken();
  const session = await Session.create({
    user: user._id,
    tokenHash: hashToken(refreshToken),
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    ...clientInfo(req),
  });
  setRefreshCookie(res, refreshToken);
  const { token, tokenExpiresAt } = signAccessToken(user._id, session._id, accessIat(user));
  return { token, refreshToken, tokenExpiresAt, sessionId: String(session._id) };
};

const revokeSession = (sessionId, reason) =>
  Session.updateOne({ _id: sessionId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedReason: reason } });

/**
 * Revoke every live session of a user, optionally keeping one (the caller's).
 * @returns {Promise<number>} sessions revoked
 */
const revokeAllSessions = async (userId, reason, { exceptSessionId } = {}) => {
  const filter = { user: userId, revokedAt: null };
  if (exceptSessionId) filter._id = { $ne: exceptSessionId };
  const result = await Session.updateMany(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
  return result.modifiedCount || 0;
};

/** Revoke the session a refresh token belongs to (current or just-rotated). */
const revokeByRefreshToken = async (refreshToken, reason) => {
  const h = hashToken(refreshToken);
  const session = await Session.findOne({ $or: [{ tokenHash: h }, { previousTokenHash: h }] }).select("_id user");
  if (session) await revokeSession(session._id, reason);
  return session;
};

const assertUsable = (user) => {
  if (!user) throw new SessionError(403, "Invalid or revoked refresh token", "invalid_refresh_token");
  if (user.isBlocked) throw new SessionError(403, "User account is blocked", "account_blocked");
  if (user.status !== "active") throw new SessionError(403, "User account is not active", "account_inactive");
};

/**
 * Exchange a refresh token for a new access token and a new refresh token.
 *
 * @returns {Promise<{ token, tokenExpiresAt, refreshToken: string|null }>}
 *   refreshToken is null when the request was a concurrent duplicate of a
 *   refresh that already rotated — keep using the newer one.
 * @throws {SessionError}
 */
const rotateSession = async (refreshToken, req, res) => {
  if (typeof refreshToken !== "string" || !refreshToken) {
    throw new SessionError(401, "Refresh token is required", "refresh_token_required");
  }
  const h = hashToken(refreshToken);
  const now = new Date();
  const next = newRefreshToken();

  const session = await Session.findOneAndUpdate(
    { tokenHash: h, ...liveFilter() },
    {
      $set: {
        tokenHash: hashToken(next),
        previousTokenHash: h,
        rotatedAt: now,
        lastUsedAt: now,
        expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
        ...clientInfo(req),
      },
    },
    { new: true },
  );

  if (!session) {
    const replayed = await Session.findOne({ previousTokenHash: h, ...liveFilter() });
    if (!replayed) {
      throw new SessionError(403, "Invalid or revoked refresh token", "invalid_refresh_token");
    }
    if (now - replayed.rotatedAt > ROTATION_GRACE_MS) {
      await revokeSession(replayed._id, "refresh_token_reuse");
      audit.log({
        action: "user.session_reuse_detected",
        actor: { userId: replayed.user, ...clientInfo(req) },
        resource: { type: "user", id: replayed.user },
        metadata: { sessionId: String(replayed._id) },
      });
      throw new SessionError(403, "Refresh token was already used. Please login again.", "refresh_token_reused");
    }
    const user = await User.findById(replayed.user).select("isBlocked status passwordChangedAt");
    assertUsable(user);
    return { ...signAccessToken(user._id, replayed._id, accessIat(user)), refreshToken: null };
  }

  const user = await User.findById(session.user).select("isBlocked status passwordChangedAt");
  try {
    assertUsable(user);
  } catch (error) {
    await revokeSession(session._id, error.code);
    throw error;
  }

  setRefreshCookie(res, next);
  return { ...signAccessToken(user._id, session._id, accessIat(user)), refreshToken: next };
};

/** A user's live sessions, newest first, marking the caller's own. */
const listSessions = async (userId, currentSessionId) => {
  const rows = await Session.find({ user: userId, ...liveFilter() })
    .select("userAgent ip createdAt lastUsedAt expiresAt")
    .sort({ lastUsedAt: -1 })
    .lean();
  return rows.map((s) => ({
    _id: s._id,
    userAgent: s.userAgent || null,
    ip: s.ip || null,
    createdAt: s.createdAt,
    lastUsedAt: s.lastUsedAt,
    expiresAt: s.expiresAt,
    current: String(s._id) === String(currentSessionId),
  }));
};

module.exports = {
  SessionError,
  ACCESS_TOKEN_TTL_S,
  REFRESH_TOKEN_TTL_MS,
  ROTATION_GRACE_MS,
  COOKIE_NAME,
  hashToken,
  signAccessToken,
  verifyAccessToken,
  isSessionLive,
  liveSessionIds,
  startSession,
  rotateSession,
  revokeSession,
  revokeAllSessions,
  revokeByRefreshToken,
  clearRefreshCookie,
  listSessions,
};
