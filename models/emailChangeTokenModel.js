const mongoose = require("mongoose");

/**
 * The code for a pending email change (PUT /api/user/edit-user). Kept apart
 * from the shared Token collection and keyed by user, so one account's
 * guesses can never count against, overwrite or delete another account's
 * code — even when both have asked for the same new address.
 */
const emailChangeTokenSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  // The pending address the code was sent to. Indexed for the per-address
  // resend cooldown.
  email: { type: String, required: true, index: true },
  code: { type: String, required: true },
  // Wrong guesses so far. Counted before each comparison; see verifyEmailChange.
  attempts: { type: Number, default: 0 },
  // Reset on every (re)issue, which restarts the TTL.
  createdAt: { type: Date, default: Date.now, expires: 900 }, // 15 minutes
});

module.exports = mongoose.model("EmailChangeToken", emailChangeTokenSchema);
