const Token = require("../../models/tokensModel");
const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const Validate = require("../../Helpers/Validate");
const { checkCode, PURPOSE, REASON_MESSAGES } = require("../../services/otpService");

/**
 * @function verifyResetToken
 * @description Step 2 of 3 — checks the 6-digit reset code from the email.
 *
 *   - Five wrong codes destroy it (services/otpService).
 *   - On success the code is cleared (no replay) and a one-time `resetSession`
 *     nonce is returned; only its SHA-256 is stored. Step 3
 *     (PUT /api/user/reset-password) requires it, binding the password change
 *     to the client that passed this step.
 *
 * @param {string} req.body.email - The email the code was sent to
 * @param {string} req.body.code  - The 6-digit code
 * @returns {{ resetSession: string }}
 */
const verifyResetToken = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);
  const { code } = req.body || {};

  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, message: "Invalid email" });
  }

  if (!/^\d{6}$/.test(String(code ?? "").trim())) {
    return res.status(400).json({ success: false, message: "code must be a 6-digit number" });
  }

  const check = await checkCode(email, PURPOSE.RESET_PASSWORD, code);
  if (!check.ok) {
    return res.status(400).json({ success: false, code: check.reason, message: REASON_MESSAGES[check.reason] });
  }

  const resetSession = crypto.randomBytes(32).toString("hex");
  const sessionHash = crypto.createHash("sha256").update(resetSession).digest("hex");

  await Token.updateOne(
    { _id: check.record._id },
    { $set: { verified: true, code: "", sessionHash } }, // clearing the code prevents replay
  );

  res.status(200).json({
    success: true,
    message: "Code verified. You may now reset your password.",
    resetSession, // caller must send this back in step 3
  });
});

module.exports = verifyResetToken;
