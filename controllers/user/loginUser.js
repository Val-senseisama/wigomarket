const User = require("../../models/userModel");
const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const { startSession } = require("../../services/sessionService");
const { challengeResponse } = require("../../services/twoFactorService");

/**
 * @function loginUser
 * @description Signs in with email + password and starts a session for this
 * device. Web clients get the refresh token as an HTTP-only cookie; mobile
 * clients store the one in the body.
 *
 * With two-factor sign-in on, the answer is `{ twoFactorRequired: true,
 * challenge }` instead of tokens; finish with POST /api/user/2fa/verify.
 *
 * Only active accounts get tokens. An unverified account gets 403
 * `email_unverified` so the client can offer POST /api/user/resend-verification.
 *
 * @param {string} req.body.email
 * @param {string} req.body.password
 * @returns {Object} _id, status, role, activeRole, token, refreshToken, tokenExpiresAt
 */
const loginUser = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);
  const { password } = req.body || {};
  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, message: "Invalid Email" });
  }

  if (!Validate.string(password)) {
    return res.status(400).json({ success: false, message: "Invalid Password" });
  }

  const findUser = await User.findOne(
    { email },
    { password: 1, status: 1, isBlocked: 1, role: 1, activeRole: 1, passwordChangedAt: 1, twoFactorEnabled: 1, _id: 1 },
  );

  // 401, not a thrown error: the global handler reported this as a 500.
  if (!findUser || !(await findUser.isPasswordMatched(password))) {
    return res.status(401).json({ success: false, message: "Invalid Credentials" });
  }

  if (findUser.isBlocked) {
    return res.status(403).json({ success: false, code: "account_blocked", message: "Account is blocked" });
  }

  if (findUser.status === "pending") {
    return res.status(403).json({
      success: false,
      code: "email_unverified",
      message: "Verify your email to sign in. Request a new code with POST /api/user/resend-verification.",
    });
  }

  if (findUser.status !== "active") {
    return res.status(403).json({ success: false, code: "account_inactive", message: "Account is not active" });
  }

  // Second factor: no tokens yet, a challenge for POST /api/user/2fa/verify.
  if (findUser.twoFactorEnabled) return res.json(await challengeResponse(findUser));

  const session = await startSession(res, findUser, req);

  res.json({
    _id: findUser._id,
    status: findUser.status,
    role: findUser.role,
    activeRole: findUser.activeRole,
    token: session.token,
    refreshToken: session.refreshToken, // for mobile clients
    tokenExpiresAt: session.tokenExpiresAt,
  });
});

module.exports = loginUser;
