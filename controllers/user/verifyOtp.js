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
 * The account's password is required too. The code proves the caller reads
 * the inbox; the password proves they are who set up the account. Without it,
 * someone could sign up with another person's email and a password of their
 * own, and the owner verifying the code would activate an account the
 * stranger can sign in to. An owner who doesn't know the password resets it
 * (forgot-password-token → verify-reset-token → reset-password), requests a
 * new code (resend-verification) and verifies with the new password.
 *
 * Five wrong codes destroy it (request a new one with
 * POST /api/user/resend-verification).
 *
 * @param {string} req.body.email
 * @param {string} req.body.code - the 6-digit code from the email
 * @param {string} req.body.password - the password chosen at sign-up
 * @returns {Object} _id, role, activeRole, token, refreshToken, tokenExpiresAt
 */
const verifyOtp = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);
  const { code, password } = req.body || {};
  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, msg: "Invalid Email", message: "Invalid Email" });
  }

  if (!Validate.string(password)) {
    return res.status(400).json({ success: false, msg: "password is required", message: "password is required" });
  }

  const check = await checkCode(email, PURPOSE.VERIFY_EMAIL, code);
  if (!check.ok) {
    const message = REASON_MESSAGES[check.reason];
    return res.status(400).json({ success: false, code: check.reason, msg: message, message });
  }

  const user = await User.findOne({ email }).select("_id role activeRole status isBlocked passwordChangedAt password");
  if (!user) {
    return res.status(404).json({ success: false, msg: "User not found", message: "User not found" });
  }
  // Only a pending account is activated: the code must not lift a block or
  // revive a deactivated account.
  if (user.isBlocked || !["pending", "active"].includes(user.status)) {
    return res.status(403).json({ success: false, msg: "Account is not active", message: "Account is not active" });
  }

  // A wrong password is not a wrong code: the attempt count is left alone.
  if (!(await user.isPasswordMatched(password))) {
    const message =
      "The password does not match the one this account was created with. " +
      "Reset it (POST /api/user/forgot-password-token), then request a new code and verify again.";
    return res.status(401).json({ success: false, code: "password_mismatch", msg: message, message });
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
