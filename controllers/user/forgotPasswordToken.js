const User = require("../../models/userModel");
const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const { forgotPasswordTemplate } = require("../../templates/Emails");
const sendEmail = require("../../controllers/emailController");
const audit = require("../../services/auditService");
const { issueCode, PURPOSE } = require("../../services/otpService");

const GENERIC = "If an account with that email exists, a reset code has been sent.";

/**
 * @function forgotPasswordToken
 * @description Step 1 of 3 — emails a 6-digit password-reset code (15-minute
 * expiry, 5 attempts). Any earlier code for the address stops working.
 *
 * Same answer whether or not the account exists. At most one code a minute
 * per address. The code is never put in the response.
 *
 * @param {string} req.body.email - Registered email address
 */
const forgotPasswordToken = asyncHandler(async (req, res) => {
  const email = Validate.normalizeEmail(req.body?.email);

  if (!Validate.email(email)) {
    return res.status(400).json({ success: false, message: "Invalid email" });
  }

  const user = await User.findOne({ email, status: { $ne: "deleted" } }, { fullName: 1, email: 1, _id: 1 });
  if (user) {
    const issued = await issueCode(email, PURPOSE.RESET_PASSWORD);
    if (issued.sent) {
      sendEmail(
        {
          to: email,
          text: `Your WigoMarket password reset code is: ${issued.code}. It expires in 15 minutes.`,
          subject: "Password Reset Code - WigoMarket",
          htm: forgotPasswordTemplate(user.fullName || "User", issued.code),
        },
        true,
      );

      audit.log({
        action: "user.password_reset_requested",
        actor: { email },
        resource: { type: "user", id: user._id },
      });
    }
  }

  res.status(200).json({ success: true, message: GENERIC, expiresIn: "15 minutes" });
});

module.exports = forgotPasswordToken;
