const User = require("../models/userModel");
const asyncHandler = require("express-async-handler");
const Store = require("../models/storeModel");
const { verifyAccessToken, isSessionLive } = require("../services/sessionService");
const { hasPermission } = require("../utils/adminPermissions");
const appConfig = require("../config/appConfig");

/**
 * Every failure path here sets an explicit status before throwing. The global
 * errorHandler falls back to 500 whenever res.statusCode is still 200, so a
 * bare `throw` would report an auth failure as a server error.
 */
const authMiddleware = asyncHandler(async (req, res, next) => {
  if (!req?.headers?.authorization?.startsWith("Bearer")) {
    res.status(401);
    throw new Error(`There is no token attached to the header`);
  }

  // A header of exactly "Bearer" (no value) yields undefined here. This used to
  // fall through without calling next() or throwing, leaving the request hanging
  // until the client timed out.
  const token = req.headers.authorization.split(" ")[1];

  if (!token) {
    res.status(401);
    throw new Error(`There is no token attached to the header`);
  }

  let decoded;
  try {
    // Also rejects refresh tokens and pre-session tokens (no typ/sid).
    decoded = verifyAccessToken(token);
  } catch (error) {
    // Scoped to token verification alone. This catch previously wrapped the
    // account checks below too, so a blocked or deactivated user was told their
    // token had expired and would loop through login forever.
    res.status(401);
    throw new Error(`Not Authorised token expired please login again`);
  }

  const [user, live] = await Promise.all([
    User.findById(decoded.id).select(User.SECRET_FIELDS_EXCLUSION),
    isSessionLive(decoded.sid, decoded.id),
  ]);

  if (!user) {
    res.status(401);
    throw new Error("User not found");
  }

  // Signed out, revoked from another device, or ended by a password reset.
  if (!live) {
    res.status(401);
    throw new Error("Session ended, please login again");
  }

  // Changing or resetting the password signs out every other session.
  if (user.issuedBeforePasswordChange(decoded.iat)) {
    res.status(401);
    throw new Error("Password was changed, please login again");
  }

  // The token is valid but the account may not be usable. 403 rather than 401:
  // re-authenticating will not help, so the client must not bounce to login.
  if (user.isBlocked) {
    res.status(403);
    throw new Error("User account is blocked");
  }

  if (user.status !== "active") {
    res.status(403);
    throw new Error("User account is not active");
  }

  // Add user info to request
  req.user = user;
  req.sessionId = decoded.sid;
  req.userId = user._id;
  req.userRoles = user.role;
  req.activeRole = user.activeRole;
  next();
});

/**
 * Authenticate when a usable Bearer token is present, otherwise continue as an
 * anonymous caller. Never rejects — it is for routes that are public but return
 * more to a signed-in user (a seller listing their own hidden products through
 * the same endpoint the storefront uses). Routes must check `req.user`
 * themselves before granting anything.
 *
 * A malformed or expired token is treated as "not signed in" rather than 401,
 * so a stale token in a browser cannot break a public page.
 */
const optionalAuthMiddleware = asyncHandler(async (req, res, next) => {
  const header = req.headers?.authorization;
  if (!header?.startsWith("Bearer ")) return next();

  const token = header.split(" ")[1];
  if (!token) return next();

  try {
    const decoded = verifyAccessToken(token);
    const [user, live] = await Promise.all([
      User.findById(decoded.id).select(User.SECRET_FIELDS_EXCLUSION),
      isSessionLive(decoded.sid, decoded.id),
    ]);

    if (
      user &&
      live &&
      !user.isBlocked &&
      user.status === "active" &&
      !user.issuedBeforePasswordChange(decoded.iat)
    ) {
      req.user = user;
      req.sessionId = decoded.sid;
      req.userId = user._id;
      req.userRoles = user.role;
      req.activeRole = user.activeRole;
    }
  } catch (error) {
    // Anonymous — deliberately swallowed.
  }

  next();
});

const isSeller = asyncHandler(async (req, res, next) => {
  const userRoles = req.userRoles;

  if (!userRoles || !userRoles.includes("seller")) {
    res.status(403);
    throw new Error("You are not a seller");
  }

  // Assign store ID if needed
  const store = await Store.findOne({ owner: req.userId }, "_id");
  req.store = store ? store._id : null;
  next();
});

const isDispatch = asyncHandler(async (req, res, next) => {
  const userRoles = req.userRoles;

  if (!userRoles || !userRoles.includes("dispatch")) {
    res.status(403);
    throw new Error("You are not a dispatch user");
  }

  next();
});

const isAdmin = asyncHandler(async (req, res, next) => {
  const userRoles = req.userRoles;

  if (!userRoles || !userRoles.includes("admin")) {
    res.status(403);
    throw new Error("You are not an admin");
  }

  // Admin actions require the user to have explicitly switched into their admin
  // role (PUT /api/user/change-role with { role: "admin" }). This keeps admin
  // operations off the default session of multi-role accounts.
  if (req.activeRole !== "admin") {
    res.status(403);
    throw new Error("Switch to your admin role to access this resource");
  }

  // Admin power behind a password alone is one phishing email away.
  if (appConfig.admin.require2fa && !req.user.twoFactorEnabled) {
    return res.status(403).json({
      success: false,
      code: "2fa_setup_required",
      message: "Turn on two-factor sign-in (POST /api/user/2fa/setup) to use admin features",
    });
  }

  next();
});

/**
 * Gate an admin endpoint on one permission of the caller's adminRole
 * (utils/adminPermissions). Use after isAdmin.
 */
const requirePermission = (permission) => (req, res, next) => {
  if (hasPermission(req.user, permission)) return next();
  return res.status(403).json({
    success: false,
    code: "permission_denied",
    message: `Your admin role (${req.user?.adminRole || "none"}) cannot do this (${permission})`,
  });
};
module.exports = {
  requirePermission,
  authMiddleware,
  optionalAuthMiddleware,
  isAdmin,
  isDispatch,
  isSeller,
};
