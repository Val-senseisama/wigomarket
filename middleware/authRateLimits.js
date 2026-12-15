/**
 * Rate limits for the unauthenticated auth endpoints.
 *
 * Login is limited twice:
 *   - per email + client IP (tight): stops one client guessing a password,
 *     without letting a stranger lock the owner out from elsewhere;
 *   - per email alone (loose): caps guessing spread across many IPs.
 * The client IP is only meaningful once TRUST_PROXY is set (app.js); until
 * then req.ip is the host proxy's address and both limits key on the email.
 *
 * Code checks are keyed by email alone on purpose: they are what bounds
 * brute-forcing a 6-digit code across re-issued codes, so an attacker hitting
 * the cap only delays the owner's next check — the accepted trade-off.
 * Code sends are capped loosely; the per-address cooldown in
 * services/otpService is what protects the inbox.
 *
 * The store is in-memory, per instance — a backstop, not the only guard.
 */
const rateLimit = require("express-rate-limit");
const Validate = require("../Helpers/Validate");

const emailOf = (req) => {
  const email = Validate.normalizeEmail(req.body?.email);
  return Validate.email(email) ? email : null;
};

const byEmail = (req) => {
  const email = emailOf(req);
  return email ? `email:${email}` : `ip:${req.ip}`;
};

const byEmailAndIp = (req) => `${byEmail(req)}|ip:${req.ip}`;

const limiter = ({ windowMs, max, message, keyGenerator, skipSuccessfulRequests = false }) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator,
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, code: "rate_limited", message },
  });

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MESSAGE = "Too many failed sign-in attempts. Please try again in 15 minutes.";

/** Failed logins per email per client. Successful ones do not count. */
const loginClientLimiter = limiter({
  windowMs: LOGIN_WINDOW_MS,
  max: 10,
  keyGenerator: byEmailAndIp,
  skipSuccessfulRequests: true,
  message: LOGIN_MESSAGE,
});

/** Failed logins per email from everywhere together. */
const loginAccountLimiter = limiter({
  windowMs: LOGIN_WINDOW_MS,
  max: 50,
  keyGenerator: byEmail,
  skipSuccessfulRequests: true,
  message: LOGIN_MESSAGE,
});

/** Code checks (sign-up verification, password-reset code) per address. */
const codeCheckLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: byEmail,
  message: "Too many attempts. Please try again in an hour.",
});

/** Code emails (resend verification, forgot password) per address. */
const codeSendLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: byEmail,
  message: "Too many codes requested. Please try again in an hour.",
});

/**
 * Two-factor code checks per account: the user from the sign-in challenge,
 * or the signed-in user. Failed attempts only.
 */
const twoFactorLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    if (req.user?._id) return `user:${req.user._id}`;
    const { readChallenge } = require("../services/twoFactorService");
    const decoded = readChallenge(req.body?.challenge);
    return decoded ? `user:${decoded.id}` : `ip:${req.ip}`;
  },
  message: "Too many attempts. Please try again in 15 minutes.",
});

module.exports = {
  twoFactorLimiter,
  loginLimiter: [loginClientLimiter, loginAccountLimiter],
  codeCheckLimiter,
  codeSendLimiter,
};
