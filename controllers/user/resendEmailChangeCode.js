const User = require("../../models/userModel");
const asyncHandler = require("express-async-handler");
const { issueEmailChangeCode } = require("./emailChangeCode");

/**
 * @function resendEmailChangeCode
 * @description Sends a fresh code for the email change started by
 * PUT /api/user/edit-user, to the same pending address. The previous code stops
 * working and the 15-minute expiry restarts. At most one code per minute.
 * @returns {Object} - { success, message, data: { pendingEmail } }
 */
const resendEmailChangeCode = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id, "_id firstname fullName pendingEmail");
  if (!user?.pendingEmail) {
    return res.status(400).json({ success: false, message: "No email change is pending" });
  }

  const result = await issueEmailChangeCode(user, user.pendingEmail);
  if (!result.sent) {
    res.set("Retry-After", String(result.retryAfter));
    return res.status(429).json({
      success: false,
      message: `Please wait ${result.retryAfter}s before requesting another code`,
      retryAfter: result.retryAfter,
    });
  }

  res.json({
    success: true,
    message: `A new code has been sent to ${user.pendingEmail}`,
    data: { pendingEmail: user.pendingEmail },
  });
});

module.exports = resendEmailChangeCode;
