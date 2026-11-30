const asyncHandler = require("express-async-handler");
const { registerAccount } = require("./signup");

/**
 * @function createBuyer
 * @description Creates a pending buyer account and emails a verification code
 * (confirm with POST /api/user/verify).
 * @param {string} req.body.email - required
 * @param {string} req.body.mobile - required
 * @param {string} req.body.password - required, at least 6 characters
 * @param {string} [req.body.fullName]
 * @param {string} [req.body.residentialAddress]
 * @param {string} [req.body.city]
 * @param {string} [req.body.state]
 */
const createBuyer = asyncHandler(async (req, res) =>
  registerAccount(req, res, {
    fields: { role: ["buyer"], activeRole: "buyer" },
    welcomeSubject: "Welcome to WigoMarket - Let's Shop!",
    message: "Account created successfully. Please check your email for your verification code.",
    present: (user) => ({
      _id: user._id,
      email: user.email,
      mobile: user.mobile,
      fullName: user.fullName,
      role: user.role,
      activeRole: user.activeRole,
      status: user.status,
    }),
  }),
);

module.exports = createBuyer;
