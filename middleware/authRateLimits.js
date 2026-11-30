/**
 * Rate limits for the unauthenticated auth endpoints.
 *
 * Keyed by the (normalised) email in the body, not by IP: the app runs behind
 * the host's proxy without `trust proxy`, so req.ip is the proxy's address and
 * an IP key would throttle everyone together (see routes/supportRouter.js).
 * Per-email keys stop password and code guessing against one account; the
 * per-code attempt cap (services/otpService) is the hard limit for codes.
 *
 * The store is in-memory, per instance — a backstop, not the only guard.
 */
const rateLimit = require("express-rate-limit");
const Validate = require("../Helpers/Validate");

const byEmail = (req) => {
  const email = Validate.normalizeEmail(req.body?.email);
  return Validate.email(email) ? `email:${email}` : `ip:${req.ip}`;
};

const limiter = ({ windowMs, max, message, skipSuccessfulRequests = false }) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator: byEmail,
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, code: "rate_limited", message },
  });

/** Failed logins per account. Successful ones do not count. */
const loginLimiter = limiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: "Too many failed sign-in attempts. Please try again in 15 minutes.",
});

/** Code checks (sign-up verification, password-reset code) per address. */
const codeCheckLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: "Too many attempts. Please try again in an hour.",
});

/** Code emails (resend verification, forgot password) per address. */
const codeSendLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: "Too many codes requested. Please try again in an hour.",
});

module.exports = { loginLimiter, codeCheckLimiter, codeSendLimiter };
