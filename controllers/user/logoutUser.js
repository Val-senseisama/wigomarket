const asyncHandler = require("express-async-handler");
const {
  verifyAccessToken,
  revokeSession,
  revokeByRefreshToken,
  clearRefreshCookie,
} = require("../../services/sessionService");

/**
 * @function logoutUser
 * @description Signs this device out: revokes its session, so both its
 * refresh token and its access token stop working at once.
 *
 * The session is found from the refresh token (body, then cookie) or, failing
 * that, from the Bearer access token. Always 204 — signing out an already
 * ended session is not an error.
 */
const logoutUser = asyncHandler(async (req, res) => {
  const refreshToken = req.body?.refreshToken || req.cookies?.refreshToken;

  if (refreshToken) {
    await revokeByRefreshToken(refreshToken, "logout");
  } else {
    const header = req.headers?.authorization;
    if (header?.startsWith("Bearer ")) {
      try {
        const decoded = verifyAccessToken(header.slice(7));
        await revokeSession(decoded.sid, "logout");
      } catch {
        // Invalid or expired: nothing to revoke.
      }
    }
  }

  clearRefreshCookie(res);
  res.sendStatus(204);
});

module.exports = logoutUser;
