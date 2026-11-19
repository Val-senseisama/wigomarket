const User = require("../../models/userModel");
const EmailChangeToken = require("../../models/emailChangeTokenModel");
const asyncHandler = require("express-async-handler");
const crypto = require("crypto");
const Validate = require("../../Helpers/Validate");
const audit = require("../../services/auditService");
const { MAX_ATTEMPTS } = require("./emailChangeCode");

/**
 * @function verifyEmailChange
 * @description Completes an email change started by PUT /api/user/edit-user.
 * The code was sent to the new address, so entering it proves the user owns it.
 * @param {string} req.body.code - the 6-digit code (required)
 * @returns {Object} - { success, message, data: { email } }
 */
const verifyEmailChange = asyncHandler(async (req, res) => {
  const { code } = req.body || {};
  if (!Validate.string(code)) {
    return res.status(400).json({ success: false, message: "Invalid code" });
  }

  const user = await User.findById(req.user._id, "email pendingEmail");
  if (!user?.pendingEmail) {
    return res.status(400).json({ success: false, message: "No email change is pending" });
  }

  // Spend an attempt before comparing. Doing it after would let a burst of
  // parallel guesses all be compared before any of them hit the cap.
  const token = await EmailChangeToken.findOneAndUpdate(
    { user: user._id, email: user.pendingEmail, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { new: true },
  );
  if (!token) {
    const exhausted = await EmailChangeToken.findOneAndDelete({ user: user._id, email: user.pendingEmail });
    return res.status(400).json({
      success: false,
      message: exhausted
        ? "Too many incorrect attempts. Request a new code."
        : "Code expired. Request the change again.",
    });
  }
  const given = Buffer.from(code.trim());
  const expected = Buffer.from(token.code);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    if (token.attempts >= MAX_ATTEMPTS) {
      await EmailChangeToken.deleteOne({ _id: token._id });
      return res.status(400).json({
        success: false,
        message: "Too many incorrect attempts. Request a new code.",
      });
    }
    return res.status(400).json({ success: false, message: "Invalid code" });
  }

  const previousEmail = user.email;
  const newEmail = user.pendingEmail;

  try {
    await User.updateOne(
      { _id: user._id, pendingEmail: newEmail },
      { $set: { email: newEmail }, $unset: { pendingEmail: 1 } },
    );
  } catch (error) {
    // Someone registered this address after the change was requested.
    if (error?.code === 11000) {
      await User.updateOne({ _id: user._id }, { $unset: { pendingEmail: 1 } });
      return res.status(409).json({ success: false, message: "Email already in use" });
    }
    throw error;
  }

  await EmailChangeToken.deleteOne({ _id: token._id });

  audit.log({
    action: "user.email_changed",
    actor: audit.actor(req),
    resource: { type: "user", id: user._id, displayName: newEmail },
    changes: { before: { email: previousEmail }, after: { email: newEmail } },
  });

  res.json({ success: true, message: "Email updated", data: { email: newEmail } });
});

module.exports = verifyEmailChange;
