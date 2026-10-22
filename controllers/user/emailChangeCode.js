const Token = require("../../models/tokensModel");
const sendEmail = require("../../controllers/emailController");
const crypto = require("crypto");
const { verificationCodeTemplate } = require("../../templates/Emails");

// Minimum gap between two codes to the same address, whichever endpoint asks.
const RESEND_COOLDOWN_MS = 60 * 1000;
// Wrong guesses allowed per code before it is destroyed.
const MAX_ATTEMPTS = 5;

/**
 * Issue a fresh 6-digit code for a pending email change and email it to the
 * new address. Any earlier code for that address stops working, and the
 * 15-minute expiry restarts.
 *
 * At most one code per address per minute, shared by edit-user and the resend
 * endpoint so neither can be used to flood an inbox.
 *
 * @param {Object} user - needs firstname/fullName for the greeting
 * @param {string} newEmail - normalised (trimmed, lowercased) address
 * @returns {Promise<{ sent: true } | { sent: false, retryAfter: number }>}
 */
async function issueEmailChangeCode(user, newEmail) {
  const existing = await Token.findOne({ email: newEmail }, "createdAt").lean();
  const elapsed = existing ? Date.now() - new Date(existing.createdAt).getTime() : Infinity;
  if (elapsed < RESEND_COOLDOWN_MS) {
    return { sent: false, retryAfter: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000) };
  }

  // Digits only, like the other OTPs the app asks for.
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  // One outstanding code per address. Replacing createdAt restarts the TTL.
  await Token.findOneAndUpdate(
    { email: newEmail },
    { email: newEmail, code, verified: false, sessionHash: null, attempts: 0, createdAt: new Date() },
    { upsert: true },
  );
  sendEmail(
    {
      to: newEmail,
      text: "",
      subject: "Confirm your new email - WigoMarket",
      htm: verificationCodeTemplate(user.firstname || user.fullName || "User", code),
    },
    true,
  );
  return { sent: true };
}

module.exports = { issueEmailChangeCode, MAX_ATTEMPTS };
