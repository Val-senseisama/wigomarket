const User = require("../../models/userModel");
const Token = require("../../models/tokensModel");
const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const { checkCode, PURPOSE, REASON_MESSAGES } = require("../../services/otpService");
const { startSession } = require("../../services/sessionService");

/**
 * @function verifyOtp
 * @description Confirms the sign-up code emailed to a new account, activates
 * it and signs the user in on this device.
 *
 * Five wrong codes destroy it (request a new one with
 * POST /api/user/resend-verification).
 *
 * @param {string} req.body.email
 * @param {string} req.body.code - the 6-digit code from the email
 * @returns {Object} _id, role, activeRole, token, refreshToken, tokenExpiresAt
 */
const verifyOtp = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);
  const code = req.body?.code;
  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, msg: "Invalid Email", message: "Invalid Email" });
  }

  const check = await checkCode(email, PURPOSE.VERIFY_EMAIL, code);
  if (!check.ok) {
    const message = REASON_MESSAGES[check.reason];
    return res.status(400).json({ success: false, code: check.reason, msg: message, message });
  }

  const user = await User.findOne({ email }).select("_id role activeRole status isBlocked passwordChangedAt");
  if (!user) {
    return res.status(404).json({ success: false, msg: "User not found", message: "User not found" });
  }
  // Only a pending account is activated: the code must not lift a block or
  // revive a deactivated account.
  if (user.isBlocked || !["pending", "active"].includes(user.status)) {
    return res.status(403).json({ success: false, msg: "Account is not active", message: "Account is not active" });
  }

  await Token.deleteOne({ _id: check.record._id });
  if (user.status === "pending") {
    await User.updateOne({ _id: user._id, status: "pending" }, { $set: { status: "active" } });
    user.status = "active";
  }

  const session = await startSession(res, user, req);

  res.json({
    success: true,
    msg: "Email verified successfully",
    _id: user._id,
    role: user.role,
    activeRole: user.activeRole,
    token: session.token,
    refreshToken: session.refreshToken, // for mobile clients
    tokenExpiresAt: session.tokenExpiresAt,
  });
});

module.exports = verifyOtp;
