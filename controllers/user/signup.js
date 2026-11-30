const User = require("../../models/userModel");
const Validate = require("../../Helpers/Validate");
const sendEmail = require("../../controllers/emailController");
const { welcome, verificationCodeTemplate } = require("../../templates/Emails");
const audit = require("../../services/auditService");
const { issueCode, PURPOSE } = require("../../services/otpService");

const MIN_PASSWORD_LENGTH = 6;

class SignupError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * The fields every sign-up shares, validated and normalised.
 * @throws {SignupError}
 */
const readCredentials = (body = {}) => {
  const email = Validate.normalizeEmail(body.email);
  if (!Validate.email(email)) throw new SignupError("Invalid Email");
  if (!Validate.string(body.mobile)) throw new SignupError("Invalid Mobile Number");
  if (!Validate.string(body.password) || body.password.length < MIN_PASSWORD_LENGTH) {
    throw new SignupError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  return { email, mobile: Validate.formatPhone(body.mobile), password: body.password };
};

/**
 * Email the sign-up verification code. The code is never put in a response.
 * @returns {Promise<{ sent: boolean, retryAfter?: number }>}
 */
const sendVerificationCode = async (email, name, { ignoreCooldown = false } = {}) => {
  const issued = await issueCode(email, PURPOSE.VERIFY_EMAIL, { ignoreCooldown });
  if (!issued.sent) return issued;
  sendEmail(
    {
      to: email,
      text: `Your WigoMarket verification code is: ${issued.code}. It expires in 15 minutes.`,
      subject: "Account Verification - WigoMarket",
      htm: verificationCodeTemplate(name || "User", issued.code),
    },
    true,
  );
  return { sent: true };
};

/**
 * Create a pending account, email the welcome message and its verification
 * code, and answer 201. Validation failures answer 400.
 *
 * @param {Object} opts
 * @param {Object} opts.fields - role-specific user fields (role, activeRole, ...)
 * @param {string} opts.welcomeSubject
 * @param {string} opts.message - success message
 * @param {(user) => Object} opts.present - the user as returned to the client
 * @param {(body) => void} [opts.validate] - role-specific checks; throw SignupError
 */
const registerAccount = async (req, res, { fields, welcomeSubject, message, present, validate }) => {
  try {
    const { email, mobile, password } = readCredentials(req.body);
    validate?.(req.body);

    const [byEmail, byMobile] = await Promise.all([
      User.exists({ email }),
      User.exists({ mobile }),
    ]);
    if (byEmail || byMobile) throw new SignupError("User already exists");

    const fullName = Validate.string(req.body.fullName) ? req.body.fullName.trim() : "";
    const user = await User.create({
      email,
      mobile,
      password,
      fullName,
      residentialAddress: req.body.residentialAddress || "",
      city: req.body.city || "",
      state: req.body.state || "",
      ...fields,
    });

    sendEmail({ to: email, text: "Welcome to WigoMarket!", subject: welcomeSubject, htm: welcome() }, true);
    await sendVerificationCode(email, fullName, { ignoreCooldown: true });

    audit.log({
      action: "user.created",
      actor: { email, ip: req.ip },
      resource: { type: "user", id: user._id },
      metadata: { role: user.role },
    });

    return res.status(201).json({ success: true, message, data: { user: present(user) } });
  } catch (error) {
    if (error instanceof SignupError) {
      return res.status(error.statusCode).json({ success: false, msg: error.message, message: error.message });
    }
    // Lost a race with a concurrent sign-up for the same email or mobile.
    if (error?.code === 11000) {
      return res.status(400).json({ success: false, msg: "User already exists", message: "User already exists" });
    }
    throw error;
  }
};

module.exports = { SignupError, registerAccount, sendVerificationCode, MIN_PASSWORD_LENGTH };
