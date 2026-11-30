/**
 * @file otpService.js
 * @description Emailed one-time codes for sign-up verification and password
 * reset (models/tokensModel).
 *
 *   - 6 digits from the OS CSPRNG; only the SHA-256 is stored.
 *   - Bound to a purpose: a reset code cannot verify a sign-up, or the reverse.
 *   - MAX_ATTEMPTS wrong guesses destroy the code.
 *   - At most one code per address per RESEND_COOLDOWN_MS, so an inbox cannot
 *     be flooded.
 *   - Expires after CODE_TTL_MS (the model's TTL index also deletes it).
 */
const crypto = require("crypto");
const Token = require("../models/tokensModel");

const PURPOSE = Object.freeze({
  VERIFY_EMAIL: "verify_email",
  RESET_PASSWORD: "reset_password",
});
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_MS = 60 * 1000;
const CODE_TTL_MS = 15 * 60 * 1000;

const hashCode = (code) => crypto.createHash("sha256").update(String(code)).digest("hex");

const sameHash = (a, b) => {
  const x = Buffer.from(String(a), "utf8");
  const y = Buffer.from(String(b), "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** A 6-digit code as typed by the user: digits only, as a string. */
const isWellFormed = (code) => /^\d{6}$/.test(String(code ?? "").trim());

/**
 * Issue a new code for the address, replacing any earlier one.
 *
 * @param {string} email - normalised (trimmed, lowercased)
 * @param {string} purpose - PURPOSE.*
 * @param {{ ignoreCooldown?: boolean }} [opts] - sign-up sends the first code unconditionally
 * @returns {Promise<{ sent: true, code: string } | { sent: false, retryAfter: number }>}
 *   The caller emails `code`; it is never stored or returned to the client.
 */
async function issueCode(email, purpose, { ignoreCooldown = false } = {}) {
  if (!ignoreCooldown) {
    const latest = await Token.findOne({ email }, "createdAt").lean();
    const elapsed = latest ? Date.now() - new Date(latest.createdAt).getTime() : Infinity;
    if (elapsed < RESEND_COOLDOWN_MS) {
      return { sent: false, retryAfter: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000) };
    }
  }

  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  await Token.findOneAndUpdate(
    { email },
    {
      email,
      purpose,
      code: hashCode(code),
      attempts: 0,
      verified: false,
      sessionHash: null,
      createdAt: new Date(),
    },
    { upsert: true },
  );
  return { sent: true, code };
}

/**
 * Check a code. A wrong guess counts toward MAX_ATTEMPTS; the last one
 * destroys the code. A correct code is NOT consumed here — the caller decides
 * (sign-up deletes it, password reset marks it verified).
 *
 * @returns {Promise<{ ok: true, record } | { ok: false, reason: "invalid"|"expired"|"too_many_attempts" }>}
 */
async function checkCode(email, purpose, code) {
  if (!isWellFormed(code)) return { ok: false, reason: "invalid" };

  const record = await Token.findOne({ email, purpose });
  if (!record || !record.code) return { ok: false, reason: "invalid" };

  if (Date.now() - new Date(record.createdAt).getTime() > CODE_TTL_MS) {
    await Token.deleteOne({ _id: record._id });
    return { ok: false, reason: "expired" };
  }

  if (sameHash(record.code, hashCode(String(code).trim()))) return { ok: true, record };

  // Count the miss atomically so parallel guesses cannot all slip under the cap.
  const updated = await Token.findOneAndUpdate(
    { _id: record._id },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!updated || updated.attempts >= MAX_ATTEMPTS) {
    await Token.deleteOne({ _id: record._id });
    return { ok: false, reason: "too_many_attempts" };
  }
  return { ok: false, reason: "invalid" };
}

const REASON_MESSAGES = {
  invalid: "Invalid or expired code",
  expired: "Code has expired. Please request a new one.",
  too_many_attempts: "Too many wrong attempts. Please request a new code.",
};

module.exports = {
  PURPOSE,
  MAX_ATTEMPTS,
  RESEND_COOLDOWN_MS,
  CODE_TTL_MS,
  hashCode,
  issueCode,
  checkCode,
  REASON_MESSAGES,
};
