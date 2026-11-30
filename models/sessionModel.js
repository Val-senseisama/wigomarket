const mongoose = require("mongoose");

/**
 * One signed-in device. The refresh token itself is never stored: only its
 * SHA-256, so a database leak does not hand out live sessions.
 *
 * Each access token carries this session's _id (`sid`) and is accepted only
 * while the session is live, so signing out, revoking a device, a password
 * reset or blocking the account takes effect on the next request rather than
 * when the access token expires.
 *
 * Refresh tokens rotate on every use. The token just replaced is kept as
 * `previousTokenHash` so a replay can be recognised: within a short grace
 * window it is treated as a concurrent refresh from the same client, after it
 * as a stolen token, and the session is revoked.
 */
const sessionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    previousTokenHash: { type: String, default: null, index: { sparse: true } },
    rotatedAt: { type: Date, default: null },
    userAgent: { type: String, maxlength: 512 },
    ip: { type: String, maxlength: 64 },
    lastUsedAt: { type: Date, default: Date.now },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
    // Sliding: pushed forward on every refresh. MongoDB deletes the row once
    // it passes (TTL index below), revoked or not.
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("Session", sessionSchema);
