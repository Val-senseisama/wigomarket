const mongoose = require("mongoose");

/**
 * The one outstanding emailed code for an address: sign-up verification or
 * password reset (`purpose`). Issuing a code replaces any earlier one for the
 * address, whatever its purpose. Managed by services/otpService — only the
 * code's SHA-256 is stored.
 */
const tokenSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  purpose: {
    type: String,
    enum: ["verify_email", "reset_password"],
    required: true,
  },
  code: {
    type: String,
    required: true,
  },
  // Wrong guesses so far; the code is destroyed at otpService.MAX_ATTEMPTS.
  attempts: {
    type: Number,
    default: 0,
  },
  verified: {
    type: Boolean,
    default: false, // set to true after step 2 (verifyResetToken)
  },
  sessionHash: {
    type: String, // SHA-256 of the resetSession nonce issued in step 2
    default: null,
  },
  // Reset to now every time a code is (re)issued, which restarts the TTL.
  // No `timestamps` option: it would make createdAt immutable and silently
  // drop that reset, so a resent code could expire minutes after arriving.
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 900, // 15 minutes TTL (MongoDB auto-deletes)
  },
});

module.exports = mongoose.model("Token", tokenSchema);
