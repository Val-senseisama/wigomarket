const User = require("../../models/userModel");
const Token = require("../../models/tokensModel");
const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const audit = require("../../services/auditService");
const { startSession, revokeAllSessions } = require("../../services/sessionService");
const { challengeResponse } = require("../../services/twoFactorService");

/**
 * @function googleAuth
 * @description Signs in (or up) with a Firebase ID token from Google sign-in
 * and starts a session for this device.
 *
 * The token's email must be verified by Firebase. Without that check anyone
 * could create a Firebase account with someone else's address and be linked
 * to that person's WigoMarket account.
 *
 * Linking to a pending (never verified) account activates it, but as a fresh
 * Google account: its password, roles and profile were set by whoever signed
 * up, who may not own the address, so they are discarded.
 *
 * @param {string} req.body.idToken - Firebase ID token
 * @returns {Object} data: user fields + token, refreshToken, tokenExpiresAt
 */
const googleAuth = asyncHandler(async (req, res) => {
  const { idToken } = req.body || {};

  if (!Validate.string(idToken)) {
    return res.status(400).json({ success: false, message: "ID token is required" });
  }

  let decoded;
  try {
    const admin = require("firebase-admin");
    decoded = await admin.auth().verifyIdToken(idToken);
  } catch (error) {
    return res.status(401).json({ success: false, message: "Invalid Google ID token" });
  }

  const { uid, name, picture } = decoded;
  const email = Validate.normalizeEmail(decoded.email);

  if (!Validate.email(email) || decoded.email_verified !== true) {
    return res.status(403).json({
      success: false,
      code: "email_unverified",
      message: "This Google account's email is not verified",
    });
  }

  let user = await User.findOne({ firebaseUid: uid });
  let linked = false;
  let created = false;

  if (!user) {
    const existing = await User.findOne({ email });
    if (existing) {
      if (existing.status === "pending") {
        // Nobody ever proved they own this address, so everything on the
        // account may be an attacker's (account pre-hijacking: sign up with
        // the victim's email and a known password, wait for the victim to
        // verify it via Google). Start it over as a fresh Google account.
        existing.set({
          password: null,
          fullName: name || "",
          image: picture,
          role: ["buyer"],
          activeRole: "buyer",
          status: "active",
          mobile: undefined,
          residentialAddress: "",
          city: "",
          state: "",
          gender: undefined,
          nickname: undefined,
          nextOfKin: undefined,
          modeOfTransport: undefined,
          savedAddresses: [],
          checkoutProfile: undefined,
        });
        await Promise.all([
          Token.deleteMany({ email }),
          revokeAllSessions(existing._id, "google_link_pending"),
        ]);
      } else {
        existing.fullName = existing.fullName || name;
        existing.image = existing.image || picture;
      }
      existing.firebaseUid = uid;
      await existing.save();
      user = existing;
      linked = true;
    } else {
      user = await User.create({
        firebaseUid: uid,
        email,
        fullName: name,
        image: picture,
        role: ["buyer"],
        activeRole: "buyer",
        status: "active",
        password: null,
      });
      created = true;
    }
  }

  if (user.isBlocked) {
    return res.status(403).json({ success: false, code: "account_blocked", message: "User account is blocked" });
  }
  if (user.status !== "active") {
    return res.status(403).json({ success: false, code: "account_inactive", message: "User account is not active" });
  }

  if (linked || created) {
    audit.log({
      action: created ? "user.created" : "user.google_linked",
      actor: { email, ip: req.ip },
      resource: { type: "user", id: user._id },
      metadata: { provider: "google" },
    });
  }

  // Google is the first factor only: an account with two-factor on still
  // needs its code (POST /api/user/2fa/verify).
  if (user.twoFactorEnabled) return res.json(await challengeResponse(user));

  const session = await startSession(res, user, req);

  res.json({
    success: true,
    message: "Google authentication successful",
    data: {
      _id: user._id,
      fullName: user.fullName,
      email: user.email,
      image: user.image,
      role: user.role,
      activeRole: user.activeRole,
      status: user.status,
      token: session.token,
      refreshToken: session.refreshToken, // for mobile clients
      tokenExpiresAt: session.tokenExpiresAt,
      isGoogleAuth: true,
    },
  });
});

module.exports = googleAuth;
