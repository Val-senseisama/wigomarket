const asyncHandler = require("express-async-handler");
const User = require("../../models/userModel");
const Validate = require("../../Helpers/Validate");
const audit = require("../../services/auditService");
const tf = require("../../services/twoFactorService");
const sendEmail = require("../emailController");
const { startSession, revokeAllSessions } = require("../../services/sessionService");

/**
 * Re-authentication for changing 2FA: the password for password accounts, a
 * fresh Google ID token (`idToken`) for the same Google account otherwise.
 * @returns {Promise<string|null>} an error message, or null if it passed
 */
const reauthenticate = async (user, body = {}) => {
  if (user.password) {
    return (await user.isPasswordMatched(body.password)) ? null : "Incorrect password";
  }
  if (!Validate.string(body.idToken)) return "Sign in with Google again (idToken) to confirm it's you";
  try {
    const decoded = await require("firebase-admin").auth().verifyIdToken(body.idToken, true);
    const fresh = Date.now() / 1000 - decoded.auth_time < 5 * 60;
    return decoded.uid === user.firebaseUid && fresh ? null : "Sign in with Google again to confirm it's you";
  } catch {
    return "Sign in with Google again to confirm it's you";
  }
};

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
 * POST /api/user/2fa/enable { code, password | idToken } — confirm setup with
 * a code from the app and the account's password (or, for Google-only
 * accounts, a fresh Google ID token), so a stolen session can't lock the
 * owner out. Turns two-factor on, returns recovery codes (shown once), signs
 * out every other device and emails the owner.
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
  const reauthError = await reauthenticate(user, req.body);
  if (reauthError) return res.status(401).json({ success: false, code: "reauth_failed", message: reauthError });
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
  // Tell the owner, in case it wasn't them. Best effort.
  sendEmail({
    to: user.email,
    subject: "Two-factor sign-in was turned on",
    text: "Two-factor sign-in was just turned on for your WigoMarket account. If this wasn't you, reset your password and contact support right away.",
    htm: "<p>Two-factor sign-in was just turned on for your WigoMarket account.</p><p>If this wasn't you, reset your password and contact support right away.</p>",
  }).catch(() => {});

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
  const expired = () =>
    res.status(401).json({ success: false, code: "challenge_expired", message: "Sign-in expired. Please sign in again." });
  const decoded = tf.readChallenge(challenge);
  if (!decoded) return expired();
  if (!Validate.string(code) && !Validate.string(recoveryCode)) {
    return res.status(400).json({ success: false, message: "code or recoveryCode is required" });
  }

  const user = await loadWithSecrets(decoded.id);
  if (!user || user.isBlocked || user.status !== "active") {
    return res.status(403).json({ success: false, message: "Account is not active" });
  }
  // Only the latest challenge, unused, and not from before a password change.
  if (!tf.checkChallenge(user, decoded)) return expired();

  const check = await tf.verifyForUser(user, {
    code: Validate.string(code) ? code : undefined,
    recoveryCode: Validate.string(recoveryCode) ? recoveryCode : undefined,
  });
  if (!check.ok) {
    await tf.failChallenge(user._id, decoded.nonce);
    audit.log({
      action: "user.2fa_failed",
      actor: { userId: user._id, email: user.email, ip: req.ip },
      resource: { type: "user", id: user._id },
      status: "failure",
    });
    return res.status(401).json({ success: false, code: "invalid_code", message: "That code is not valid" });
  }

  // Single use: a second request racing with the same challenge loses here.
  if (!(await tf.consumeChallenge(user._id, decoded.nonce))) return expired();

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
