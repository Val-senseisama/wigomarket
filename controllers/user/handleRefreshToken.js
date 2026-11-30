const asyncHandler = require("express-async-handler");
const { rotateSession, SessionError } = require("../../services/sessionService");

/**
 * @function handleRefreshToken
 * @description Exchanges a refresh token for a new access token AND a new
 * refresh token. The one sent is retired: store the returned refreshToken.
 *
 * The token is read from the body first (mobile, and the admin portal), then
 * the HTTP-only cookie (web).
 *
 * `refreshToken` is null when this request duplicated a refresh that had just
 * rotated the same token (two tabs or retries in flight together) — keep the
 * newer token you already have. Re-using a retired token after that grace
 * window signs the device out.
 */
const handleRefreshToken = asyncHandler(async (req, res) => {
  const refreshToken = req.body?.refreshToken || req.cookies?.refreshToken;

  try {
    const result = await rotateSession(refreshToken, req, res);
    res.json({
      success: true,
      token: result.token,
      refreshToken: result.refreshToken,
      tokenExpiresAt: result.tokenExpiresAt,
    });
  } catch (error) {
    if (error instanceof SessionError) {
      return res.status(error.statusCode).json({ success: false, code: error.code, message: error.message });
    }
    throw error;
  }
});

module.exports = handleRefreshToken;
