const EmailChangeToken = require("../../models/emailChangeTokenModel");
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
 * At most one code a minute per address (so no inbox can be flooded, from any
 * number of accounts) and per account (so one account cannot spray codes at
 * many addresses), shared by edit-user and the resend endpoint.
 *
 * @param {Object} user - the account; needs _id, and firstname/fullName for the greeting
 * @param {string} newEmail - normalised (trimmed, lowercased) address
 * @returns {Promise<{ sent: true } | { sent: false, retryAfter: number }>}
 */
async function issueEmailChangeCode(user, newEmail) {
  const latest = await EmailChangeToken.findOne(
    { $or: [{ user: user._id }, { email: newEmail }] },
    "createdAt",
  )
    .sort({ createdAt: -1 })
    .lean();
  const elapsed = latest ? Date.now() - new Date(latest.createdAt).getTime() : Infinity;
  if (elapsed < RESEND_COOLDOWN_MS) {
    return { sent: false, retryAfter: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000) };
  }

  // Digits only, like the other OTPs the app asks for.
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  // One outstanding code per account; a new one replaces it and restarts the TTL.
  await EmailChangeToken.findOneAndUpdate(
    { user: user._id },
    { user: user._id, email: newEmail, code, attempts: 0, createdAt: new Date() },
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
