const User = require("../../models/userModel");
const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const { sendVerificationCode } = require("./signup");

const GENERIC = "If that account is waiting for verification, a new code has been sent.";

/**
 * @function resendVerification
 * @description Emails a fresh sign-up code to an account that has not been
 * verified yet; the previous code stops working.
 *
 * The answer is the same whether or not the account exists or is already
 * verified, so it cannot be used to discover accounts. At most one code a
 * minute per address (services/otpService).
 *
 * @param {string} req.body.email
 */
const resendVerification = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);
  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, message: "Invalid email" });
  }

  const user = await User.findOne({ email }, { status: 1, isBlocked: 1, fullName: 1 }).lean();
  if (user && user.status === "pending" && !user.isBlocked) {
    await sendVerificationCode(email, user.fullName);
  }

  res.json({ success: true, message: GENERIC });
});

module.exports = resendVerification;
