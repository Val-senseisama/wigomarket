const asyncHandler = require("express-async-handler");
const User = require("../../models/userModel");
const Validate = require("../../Helpers/Validate");
const audit = require("../../services/auditService");
const tf = require("../../services/twoFactorService");
const { startSession, revokeAllSessions } = require("../../services/sessionService");

const loadWithSecrets = (id) =>
  User.findById(id).select("twoFactor email password firebaseUid twoFactorEnabled status isBlocked role activeRole passwordChangedAt");

/**
 * POST /api/user/2fa/setup — start turning two-factor on: a new secret for
 * the authenticator app. Nothing changes until it is confirmed with a code
 * (POST /api/user/2fa/enable).
 */
const setupTwoFactor = asyncHandler(async (req, res) => {
  const user = await loadWithSecrets(req.user._id);
  if (user.twoFactorEnabled) {
    return res.status(409).json({ success: false, message: "Two-factor sign-in is already on" });
  }
  const secret = tf.newSecret();
  await User.updateOne({ _id: user._id }, { $set: { "twoFactor.pendingSecret": tf.encrypt(secret) } });
  res.json({
    success: true,
    data: {
      secret, // for typing into the app by hand
      otpauthUrl: tf.otpauthUrl(secret, user.email), // for a QR code
    },
  });
});

/**
 * POST /api/user/2fa/enable { code } — confirm setup with a code from the
 * app. Turns two-factor on, returns recovery codes (shown once), and signs
 * out every other device.
 */
const enableTwoFactor = asyncHandler(async (req, res) => {
  const user = await loadWithSecrets(req.user._id);
  if (user.twoFactorEnabled) {
    return res.status(409).json({ success: false, message: "Two-factor sign-in is already on" });
  }
  const pending = user.twoFactor?.pendingSecret;
  if (!pending) {
    return res.status(400).json({ success: false, message: "Start with POST /api/user/2fa/setup" });
  }
  const secret = tf.decrypt(pending);
  const step = tf.matchStep(secret, req.body?.code);
  if (step === null) {
    return res.status(400).json({ success: false, code: "invalid_code", message: "That code is not valid. Check the time on your phone and try again." });
  }

  const recovery = tf.newRecoveryCodes();
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        twoFactorEnabled: true,
        "twoFactor.secret": pending,
        "twoFactor.recoveryCodes": recovery.hashed,
        "twoFactor.lastUsedStep": step,
        "twoFactor.enabledAt": new Date(),
      },
      $unset: { "twoFactor.pendingSecret": 1 },
    },
  );
  await revokeAllSessions(user._id, "two_factor_enabled", { exceptSessionId: req.sessionId });

  audit.log({
    action: "user.2fa_enabled",
    actor: audit.actor(req),
    resource: { type: "user", id: user._id, displayName: user.email },
  });

  res.json({
    success: true,
    message: "Two-factor sign-in is on. Keep these recovery codes somewhere safe — each works once.",
    data: { recoveryCodes: recovery.plain },
  });
});

/**
 * POST /api/user/2fa/disable { code | recoveryCode, password } — turn
 * two-factor off. Needs a current code and, for password accounts, the password.
 */
const disableTwoFactor = asyncHandler(async (req, res) => {
  const user = await loadWithSecrets(req.user._id);
  if (!user.twoFactorEnabled) {
    return res.status(409).json({ success: false, message: "Two-factor sign-in is not on" });
  }
  const { code, recoveryCode, password } = req.body || {};
  if (user.password && !(await user.isPasswordMatched(password))) {
    return res.status(401).json({ success: false, message: "Incorrect password" });
  }
  const check = await tf.verifyForUser(user, { code, recoveryCode });
  if (!check.ok) {
    return res.status(400).json({ success: false, code: "invalid_code", message: "That code is not valid" });
  }

  await User.updateOne({ _id: user._id }, { $set: { twoFactorEnabled: false }, $unset: { twoFactor: 1 } });

  audit.log({
    action: "user.2fa_disabled",
    actor: audit.actor(req),
    resource: { type: "user", id: user._id, displayName: user.email },
    metadata: { method: check.method },
  });

  res.json({ success: true, message: "Two-factor sign-in is off" });
});

/**
 * POST /api/user/2fa/verify { challenge, code | recoveryCode } — the second
 * step of signing in: trades the challenge from login (or Google sign-in) and
 * a code for a session, like a normal login.
 */
const verifyTwoFactorLogin = asyncHandler(async (req, res) => {
  const { challenge, code, recoveryCode } = req.body || {};
  const userId = tf.readChallenge(challenge);
  if (!userId) {
    return res.status(401).json({ success: false, code: "challenge_expired", message: "Sign-in expired. Please sign in again." });
  }
  if (!Validate.string(code) && !Validate.string(recoveryCode)) {
    return res.status(400).json({ success: false, message: "code or recoveryCode is required" });
  }

  const user = await loadWithSecrets(userId);
  if (!user || user.isBlocked || user.status !== "active") {
    return res.status(403).json({ success: false, message: "Account is not active" });
  }

  const check = await tf.verifyForUser(user, {
    code: Validate.string(code) ? code : undefined,
    recoveryCode: Validate.string(recoveryCode) ? recoveryCode : undefined,
  });
  if (!check.ok) {
    audit.log({
      action: "user.2fa_failed",
      actor: { userId: user._id, email: user.email, ip: req.ip },
      resource: { type: "user", id: user._id },
      status: "failure",
    });
    return res.status(401).json({ success: false, code: "invalid_code", message: "That code is not valid" });
  }

  const session = await startSession(res, user, req);
  if (check.method === "recovery") {
    audit.log({
      action: "user.2fa_recovery_code_used",
      actor: { userId: user._id, email: user.email, ip: req.ip },
      resource: { type: "user", id: user._id },
      metadata: { remaining: check.remainingRecoveryCodes },
    });
  }

  res.json({
    _id: user._id,
    status: user.status,
    role: user.role,
    activeRole: user.activeRole,
    token: session.token,
    refreshToken: session.refreshToken, // for mobile clients
    tokenExpiresAt: session.tokenExpiresAt,
    ...(check.method === "recovery" && { remainingRecoveryCodes: check.remainingRecoveryCodes }),
  });
});

module.exports = { setupTwoFactor, enableTwoFactor, disableTwoFactor, verifyTwoFactorLogin };
