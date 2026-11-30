const asyncHandler = require("express-async-handler");
const { registerAccount, SignupError } = require("./signup");

const GENDERS = ["male", "female", "other"];

/**
 * @function createSeller
 * @description Creates a pending seller account and emails a verification
 * code (confirm with POST /api/user/verify). The store is created afterwards
 * with POST /api/store/create.
 * @param {string} req.body.email - required
 * @param {string} req.body.mobile - required
 * @param {string} req.body.password - required, at least 6 characters
 * @param {string} req.body.gender - required
 * @param {string} [req.body.fullName]
 * @param {string} [req.body.residentialAddress]
 * @param {string} [req.body.city]
 * @param {string} [req.body.state]
 */
const createSeller = asyncHandler(async (req, res) =>
  registerAccount(req, res, {
    validate: (body) => {
      if (!GENDERS.includes(body.gender)) throw new SignupError(`Invalid Gender. Must be one of: ${GENDERS.join(", ")}`);
    },
    fields: { role: ["seller"], activeRole: "seller", gender: req.body?.gender },
    welcomeSubject: "Welcome to WigoMarket - Start Selling!",
    message: "Seller account created successfully. Please check your email for your verification code.",
    present: (user) => ({
      _id: user._id,
      email: user.email,
      mobile: user.mobile,
      fullName: user.fullName,
      role: user.role,
      activeRole: user.activeRole,
      status: user.status,
      gender: user.gender,
    }),
  }),
);

module.exports = createSeller;
