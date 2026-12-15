const express = require("express");
const {
  createUser,
  createBuyer,
  createSeller,
  createDeliveryAgent,
  loginUser,
  getAllUsers,
  getAUser,
  deleteAUser,
  updateAUser,
  deleteMyAccount,
  verifyEmailChange,
  resendEmailChangeCode,
  blockUser,
  unblockUser,
  handleRefreshToken,
  logoutUser,
  addToCart2,
  emptyCart,
  removeFromCart,
  verifyOtp,
  forgotPasswordToken,
  getUserCart,
  updateCart,
  getUsersByStatus,
  getCurrentUser,
  changeActiveRole,
  googleAuth,
  resetPassword,
  updatePassword,
  verifyResetToken,
} = require("../controllers/user");
const { authMiddleware, isAdmin, requirePermission: can } = require("../middleware/authMiddleware");
const { setCartSelection } = require("../controllers/user/cartHandlers");
const resendVerification = require("../controllers/user/resendVerification");
const { listMySessions, revokeMySession, revokeOtherSessions } = require("../controllers/user/sessions");
const { loginLimiter, codeCheckLimiter, codeSendLimiter, twoFactorLimiter } = require("../middleware/authRateLimits");
const {
  setupTwoFactor,
  enableTwoFactor,
  disableTwoFactor,
  verifyTwoFactorLogin,
} = require("../controllers/user/twoFactor");
const rateLimit = require("express-rate-limit");
const router = express.Router();

// Email-change codes: a backstop on top of the per-code attempt cap and the
// one-code-a-minute cooldown, keyed by account (the routes are authenticated;
// req.ip is the host proxy's address, see supportRouter).
const emailChangeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => `user:${req.user._id}`,
  message: { success: false, message: "Too many attempts. Please try again in an hour." },
  standardHeaders: true,
  legacyHeaders: false,
});
/**
 * @swagger
 * /api/user/register:
 *   post:
 *     summary: Register a new user account
 *     description: Register a new user account
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - firstname
 *               - lastname
 *               - mobile
 *               - password
 *               - role
 *             properties:
 *               email:
 *                 type: string
 *                 description: User's email address
 *               firstname:
 *                 type: string
 *                 description: User's first name
 *               lastname:
 *                 type: string
 *                 description: User's last name
 *               mobile:
 *                 type: string
 *                 description: User's mobile number
 *               password:
 *                 type: string
 *                 minLength: 6
 *                 description: User's password (min 6 characters)
 *               role:
 *                 type: string
 *                 description: User's role
 *                 enum: [seller, buyer, dispatch, admin]
 *     responses:
 *       201:
 *         description: Account created (pending until the emailed code is confirmed with POST /api/user/verify)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: string
 *                 email:
 *                   type: string
 *                 firstname:
 *                   type: string
 *                 lastname:
 *                   type: string
 *                 mobile:
 *                   type: string
 *                 role:
 *                   type: string
 *       400:
 *         description: Validation error or user already exists
 */
router.post("/register", createUser);

// ==================== ROLE-SPECIFIC SIGNUP ROUTES ====================

/**
 * @swagger
 * /api/user/register/buyer:
 *   post:
 *     summary: Register a new buyer account
 *     description: >
 *       Creates a buyer account and sends two emails in the background: a welcome
 *       email and an email containing the OTP verification code. The account status
 *       is `pending` until the code is submitted to POST /api/user/verify, which
 *       activates the account and returns auth tokens so the user is immediately
 *       logged in.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - mobile
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: Email address — must be unique across all accounts
 *                 example: "buyer@example.com"
 *               mobile:
 *                 type: string
 *                 description: Mobile number — must be unique across all accounts
 *                 example: "+2348012345678"
 *               password:
 *                 type: string
 *                 format: password
 *                 minLength: 6
 *                 description: Account password (min 6 characters)
 *                 example: "password123"
 *               fullName:
 *                 type: string
 *                 description: Full name (optional)
 *                 example: "John Doe"
 *               residentialAddress:
 *                 type: string
 *                 description: Residential address (optional)
 *                 example: "123 Main Street, Lagos"
 *               city:
 *                 type: string
 *                 description: City (optional)
 *                 example: "Lagos"
 *               state:
 *                 type: string
 *                 description: State (optional)
 *                 example: "Lagos State"
 *     responses:
 *       201:
 *         description: Account created — verification email sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Account created successfully. Please check your email for your verification code."
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       properties:
 *                         _id:
 *                           type: string
 *                           description: The new user's ID — store this to reference the account before tokens are issued
 *                           example: "665f1a2b3c4d5e6f7a8b9c0d"
 *                         email:
 *                           type: string
 *                           example: "buyer@example.com"
 *                         mobile:
 *                           type: string
 *                           example: "+2348012345678"
 *                         fullName:
 *                           type: string
 *                           example: "John Doe"
 *                         role:
 *                           type: array
 *                           description: Roles assigned to this account
 *                           items:
 *                             type: string
 *                           example: ["buyer"]
 *                         activeRole:
 *                           type: string
 *                           description: The role currently in use
 *                           example: "buyer"
 *                         status:
 *                           type: string
 *                           description: >
 *                             `pending` — account is awaiting email verification.
 *                             Changes to `active` after POST /api/user/verify succeeds.
 *                           example: "pending"
 *       400:
 *         description: Validation error or duplicate email / mobile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 msg:
 *                   type: string
 *                   example: "User already exists"
 */
router.post("/register/buyer", createBuyer);

/**
 * @swagger
 * /api/user/register/seller:
 *   post:
 *     summary: Register a new seller account
 *     description: >
 *       Creates a seller account and sends two emails in the background: a welcome
 *       email and an email containing the OTP verification code. The account status
 *       is `pending` until the code is submitted to POST /api/user/verify, which
 *       activates the account and returns auth tokens. Sellers typically continue
 *       onboarding after verification (e.g. store creation, wallet setup) using
 *       the token received from the verify endpoint.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - mobile
 *               - password
 *               - gender
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: Email address — must be unique across all accounts
 *                 example: "seller@example.com"
 *               mobile:
 *                 type: string
 *                 description: Mobile number — must be unique across all accounts
 *                 example: "+2348012345678"
 *               password:
 *                 type: string
 *                 format: password
 *                 minLength: 6
 *                 description: Account password (min 6 characters)
 *                 example: "password123"
 *               gender:
 *                 type: string
 *                 enum: [male, female, other]
 *                 description: Required for seller accounts
 *                 example: "female"
 *               fullName:
 *                 type: string
 *                 description: Full name (optional)
 *                 example: "Jane Smith"
 *               residentialAddress:
 *                 type: string
 *                 description: Residential address (optional)
 *                 example: "456 Business Street, Lagos"
 *               city:
 *                 type: string
 *                 description: City (optional)
 *                 example: "Lagos"
 *               state:
 *                 type: string
 *                 description: State (optional)
 *                 example: "Lagos State"
 *     responses:
 *       201:
 *         description: Account created — verification email sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Seller account created successfully. Please check your email for your verification code."
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       properties:
 *                         _id:
 *                           type: string
 *                           description: The new user's ID — store this to reference the account before tokens are issued
 *                           example: "665f1a2b3c4d5e6f7a8b9c0d"
 *                         email:
 *                           type: string
 *                           example: "seller@example.com"
 *                         mobile:
 *                           type: string
 *                           example: "+2348012345678"
 *                         fullName:
 *                           type: string
 *                           example: "Jane Smith"
 *                         gender:
 *                           type: string
 *                           example: "female"
 *                         role:
 *                           type: array
 *                           description: Roles assigned to this account
 *                           items:
 *                             type: string
 *                           example: ["seller"]
 *                         activeRole:
 *                           type: string
 *                           description: The role currently in use
 *                           example: "seller"
 *                         status:
 *                           type: string
 *                           description: >
 *                             `pending` — account is awaiting email verification.
 *                             Changes to `active` after POST /api/user/verify succeeds.
 *                           example: "pending"
 *       400:
 *         description: Validation error, missing required field, or duplicate email / mobile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 msg:
 *                   type: string
 *                   example: "User Already Exists"
 */
router.post("/register/seller", createSeller);

/**
 * @swagger
 * /api/user/register/delivery:
 *   post:
 *     summary: Register a new delivery agent account
 *     description: >
 *       Creates a delivery agent (dispatch rider) account and sends two emails in
 *       the background: a welcome email and an email containing the OTP verification
 *       code. The account status is `pending` until the code is submitted to
 *       POST /api/user/verify, which activates the account and returns auth tokens.
 *       Riders typically continue onboarding after verification (e.g. wallet setup,
 *       dispatch profile completion) using the token received from the verify endpoint.
 *       Note: `gender`, `nextOfKin`, and `modeOfTransport` are all required for
 *       delivery agents.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - mobile
 *               - password
 *               - gender
 *               - nextOfKin
 *               - modeOfTransport
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: Email address — must be unique across all accounts
 *                 example: "rider@example.com"
 *               mobile:
 *                 type: string
 *                 description: Mobile number — must be unique across all accounts
 *                 example: "+2348012345678"
 *               password:
 *                 type: string
 *                 format: password
 *                 minLength: 6
 *                 description: Account password (min 6 characters)
 *                 example: "password123"
 *               gender:
 *                 type: string
 *                 enum: [male, female, other]
 *                 description: Required for delivery agent accounts
 *                 example: "male"
 *               fullName:
 *                 type: string
 *                 description: Full name (optional)
 *                 example: "Mike Johnson"
 *               residentialAddress:
 *                 type: string
 *                 description: Residential address (optional)
 *                 example: "789 Delivery Street, Lagos"
 *               city:
 *                 type: string
 *                 description: City (optional)
 *                 example: "Lagos"
 *               state:
 *                 type: string
 *                 description: State (optional)
 *                 example: "Lagos State"
 *               nextOfKin:
 *                 type: object
 *                 description: >
 *                   Emergency contact — required for delivery agents. Neither
 *                   field may be blank or whitespace-only.
 *                 required:
 *                   - name
 *                   - mobile
 *                 properties:
 *                   name:
 *                     type: string
 *                     description: Next of kin's full name
 *                     example: "Sarah Johnson"
 *                   mobile:
 *                     type: string
 *                     description: >
 *                       Next of kin's mobile number. Stored normalised to
 *                       234XXXXXXXXXX, as the rider's own mobile is.
 *                     example: "+2348098765432"
 *               modeOfTransport:
 *                 type: string
 *                 enum: [bike, motorcycle, car, van, truck, bicycle, feet, bus]
 *                 description: The delivery agent's primary mode of transport
 *                 example: "motorcycle"
 *     responses:
 *       201:
 *         description: Account created — verification email sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Delivery agent account created successfully. Please check your email for your verification code."
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       properties:
 *                         _id:
 *                           type: string
 *                           description: The new user's ID — store this to reference the account before tokens are issued
 *                           example: "665f1a2b3c4d5e6f7a8b9c0d"
 *                         email:
 *                           type: string
 *                           example: "rider@example.com"
 *                         mobile:
 *                           type: string
 *                           example: "+2348012345678"
 *                         fullName:
 *                           type: string
 *                           example: "Mike Johnson"
 *                         gender:
 *                           type: string
 *                           example: "male"
 *                         role:
 *                           type: array
 *                           description: Roles assigned to this account
 *                           items:
 *                             type: string
 *                           example: ["dispatch"]
 *                         activeRole:
 *                           type: string
 *                           description: The role currently in use
 *                           example: "dispatch"
 *                         status:
 *                           type: string
 *                           description: >
 *                             `pending` — account is awaiting email verification.
 *                             Changes to `active` after POST /api/user/verify succeeds.
 *                           example: "pending"
 *                         nextOfKin:
 *                           type: object
 *                           description: >
 *                             Both keys always present; a field is null rather
 *                             than an empty string when not set.
 *                           properties:
 *                             name:
 *                               type: string
 *                               nullable: true
 *                               example: "Sarah Johnson"
 *                             mobile:
 *                               type: string
 *                               nullable: true
 *                               description: Normalised to 234XXXXXXXXXX.
 *                               example: "2348098765432"
 *                         modeOfTransport:
 *                           type: string
 *                           example: "motorcycle"
 *       400:
 *         description: Validation error, missing required field, or duplicate email / mobile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 msg:
 *                   type: string
 *                   example: "User Already Exists"
 */
router.post("/register/delivery", createDeliveryAgent);

/**
 * @swagger
 * /api/user/forgot-password-token:
 *   post:
 *     summary: "Step 1 — Request password reset: sends a 6-digit OTP to the email"
 *     description: >
 *       Generates a 6-digit numeric OTP, stores a hashed copy (15-minute TTL,
 *       5 attempts), and emails it to the user. Any earlier code for the address
 *       stops working. At most one code per minute per address; a request inside
 *       that minute sends nothing. Always returns 200 with a generic message so
 *       that the existence of an account cannot be inferred from the response.
 *       Proceed to POST /api/user/verify-reset-token once the user has the code.
 *       Rate limited to 20 requests per hour per email (429).
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: The email address registered to the account
 *                 example: "user@example.com"
 *     responses:
 *       200:
 *         description: Reset code sent (or silently dropped if email not registered)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "If an account with that email exists, a reset code has been sent."
 *                 expiresIn:
 *                   type: string
 *                   example: "15 minutes"
 *       400:
 *         description: Invalid email format
 *       429:
 *         description: Too many codes requested for this email
 */
router.post("/forgot-password-token", codeSendLimiter, forgotPasswordToken);
/**
 * @swagger
 * /api/user/verify-reset-token:
 *   post:
 *     summary: "Step 2 — Verify the 6-digit OTP from the email"
 *     description: >
 *       Validates the 6-digit code that was emailed in step 1. On success:
 *       the OTP is consumed (cannot be replayed), and a one-time `resetSession`
 *       token is returned. Store this value — it is required as proof-of-possession
 *       in step 3 (PUT /api/user/reset-password). Only the client that calls this
 *       endpoint receives the `resetSession` nonce, preventing any other party from
 *       hijacking the reset even if they know the email address.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - code
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "user@example.com"
 *               code:
 *                 type: string
 *                 description: The 6-digit numeric OTP from the email
 *                 example: "482910"
 *     responses:
 *       200:
 *         description: Code verified — `resetSession` token returned for step 3
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Code verified. You may now reset your password."
 *                 resetSession:
 *                   type: string
 *                   description: >
 *                     One-time proof-of-possession token. Pass this to
 *                     PUT /api/user/reset-password as `resetSession`.
 *                     Expires with the 15-minute reset window.
 *                   example: "a3f1c8e2b9d4..."
 *       400:
 *         description: >
 *           Code is invalid, wrong format, or expired. `code` is `invalid`, `expired`
 *           or `too_many_attempts` (5 wrong codes destroy it — request a new one).
 *       429:
 *         description: Too many attempts for this email (20 per hour)
 */
router.post("/verify-reset-token", codeCheckLimiter, verifyResetToken);
/**
 * @swagger
 * /api/user/reset-password:
 *   put:
 *     summary: "Step 3 — Set new password"
 *     description: >
 *       Sets the user's new password. Requires the `resetSession` token returned
 *       by step 2 (POST /api/user/verify-reset-token) as proof that the caller
 *       is the same client that verified the OTP. The session is consumed atomically
 *       — concurrent requests cannot both succeed. The user must log in again after
 *       a successful reset. Every existing session is signed out: access tokens
 *       issued before the reset get 401, and the stored refresh token is cleared.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *               - resetSession
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: The same email used in steps 1 and 2
 *                 example: "user@example.com"
 *               password:
 *                 type: string
 *                 format: password
 *                 minLength: 6
 *                 description: The new password (min 6 characters)
 *                 example: "newSecurePassword123"
 *               resetSession:
 *                 type: string
 *                 description: >
 *                   The one-time token returned by step 2. Proves that this
 *                   client completed the OTP verification step.
 *                 example: "a3f1c8e2b9d4..."
 *     responses:
 *       200:
 *         description: Password reset successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Password reset successfully. Please log in with your new password."
 *       400:
 *         description: Invalid or expired resetSession, or password too short
 *       404:
 *         description: User not found
 */
router.put("/reset-password", resetPassword);
/**
 * @swagger
 * /api/user/login:
 *   post:
 *     summary: Log in and receive auth tokens
 *     description: >
 *       Authenticates the user with email (case-insensitive) and password and
 *       starts a session for this device. Returns an access token (valid 1 day)
 *       and a refresh token (valid 30 days, extended on every refresh). The
 *       refresh token is also set as an HTTP-only cookie (path /api/user) for web
 *       clients. Mobile clients should store the `refreshToken` from the
 *       response body securely (e.g. device keychain / secure storage) and use it
 *       to call POST /api/user/refresh when the access token expires.
 *
 *       Only active accounts can sign in. An account that has not verified its
 *       email gets 403 with `code: "email_unverified"`; send the user to the
 *       verification screen and offer POST /api/user/resend-verification.
 *
 *       **Two-factor sign-in:** when the account has it on, the 200 answer is
 *       `{ success: true, twoFactorRequired: true, challenge, challengeExpiresAt }`
 *       with no tokens. Ask for the authenticator code and finish with
 *       POST /api/user/2fa/verify.
 *
 *       Failed attempts are rate limited per 15 minutes: 10 per email from one
 *       client IP, 50 per email in total (429). (Client IPs are only told apart
 *       when the server's TRUST_PROXY is set.)
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: The email address used during registration
 *                 example: "user@example.com"
 *               password:
 *                 type: string
 *                 format: password
 *                 description: The user's password
 *                 example: "password123"
 *     responses:
 *       200:
 *         description: Login successful — full auth payload returned
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                   description: The user's unique ID
 *                   example: "665f1a2b3c4d5e6f7a8b9c0d"
 *                 status:
 *                   type: string
 *                   description: Account status
 *                   example: "active"
 *                 role:
 *                   type: array
 *                   description: All roles assigned to this user
 *                   items:
 *                     type: string
 *                   example: ["buyer"]
 *                 activeRole:
 *                   type: string
 *                   description: The role currently in use (relevant for multi-role accounts)
 *                   example: "buyer"
 *                 token:
 *                   type: string
 *                   description: "JWT access token — include as `Authorization: Bearer <token>` on authenticated requests"
 *                   example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                 refreshToken:
 *                   type: string
 *                   description: >
 *                     Opaque refresh token used to obtain a new access token without
 *                     re-logging in. Valid for 30 days from its last use. It changes on
 *                     every POST /api/user/refresh — always store the newest one. Also set
 *                     as an HTTP-only cookie for web clients. Mobile clients must store
 *                     this securely and send it in the body of POST /api/user/refresh.
 *                   example: "Qm9vdHN0cmFwLXJlZnJlc2gtdG9rZW4tZXhhbXBsZQ"
 *                 tokenExpiresAt:
 *                   type: string
 *                   format: date-time
 *                   description: >
 *                     ISO 8601 timestamp of when the access token expires.
 *                     Use this on the client to schedule silent token refresh before
 *                     the token expires (recommended: refresh ~60 seconds before expiry).
 *                   example: "2026-05-28T12:00:00.000Z"
 *       400:
 *         description: Invalid email or password format
 *       401:
 *         description: Incorrect credentials
 *       403:
 *         description: >
 *           Account cannot sign in. `code` is `email_unverified` (verify the email
 *           first), `account_blocked`, or `account_inactive`.
 *       429:
 *         description: Too many failed attempts for this email
 */
router.post("/login", loginLimiter, loginUser);
/**
 * @swagger
 * /api/user/all-users:
 *   get:
 *     summary: Get all active users (excluding pending users) — admin only
 *     description: |
 *       Lists every non-pending account's name, phone number and roles, so it
 *       requires an admin (it was previously unauthenticated). The admin
 *       portal uses the paginated `GET /api/admin/users` instead.
 *     security:
 *       - bearerAuth: []
 *     tags:
 *       - Users
 *     responses:
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       200:
 *         description: Array of user objects with selected fields
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   _id:
 *                     type: string
 *                   image:
 *                     type: string
 *                   firstname:
 *                     type: string
 *                   lastname:
 *                     type: string
 *                   role:
 *                     type: string
 *                   mobile:
 *                     type: string
 *                   nickname:
 *                     type: string
 *       400:
 *         description: Database operation fails
 */
// Admin only: it lists every account's name, phone number and roles, and was
// previously open to anyone.
router.get("/all-users", authMiddleware, isAdmin, can("users.read"), getAllUsers);
/**
 * @swagger
 * /api/user/status-users:
 *   get:
 *     summary: Get users filtered by status
 *     description: Get users filtered by status
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - status
 *             properties:
 *               status:
 *                 type: string
 *                 description: User status to filter by
 *                 enum: [active, pending, blocked]
 *     responses:
 *       200:
 *         description: Array of users matching the status
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   _id:
 *                     type: string
 *                   image:
 *                     type: string
 *                   firstname:
 *                     type: string
 *                   lastname:
 *                     type: string
 *                   role:
 *                     type: string
 *                   mobile:
 *                     type: string
 *                   nickname:
 *                     type: string
 *       400:
 *         description: Invalid status value
 */
router.get("/status-users", authMiddleware, isAdmin, can("users.read"), getUsersByStatus);
/**
 * @swagger
 * /api/user/refresh:
 *   post:
 *     summary: Exchange a refresh token for a new access token and refresh token
 *     description: >
 *       Issues a new access token AND a new refresh token. The refresh token sent
 *       is retired — store the `refreshToken` returned (web clients get it as the
 *       HTTP-only cookie automatically).
 *
 *       The token is read from the body (`refreshToken`) first, then the cookie.
 *
 *       If two refreshes with the same token race (two tabs, a retry), the second
 *       one within 30 seconds gets an access token with `refreshToken: null` —
 *       keep the newer refresh token you already have. Re-using a retired refresh
 *       token after that window is treated as theft: the device's session is
 *       revoked (403 `refresh_token_reused`) and the user must sign in again.
 *     tags:
 *       - Auth
 *     requestBody:
 *       description: Required for mobile clients (web uses the cookie automatically)
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken:
 *                 type: string
 *                 description: The latest refresh token received (login, verification or a previous refresh)
 *     responses:
 *       200:
 *         description: New tokens issued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 token:
 *                   type: string
 *                   description: New JWT access token (valid for 1 day)
 *                 refreshToken:
 *                   type: string
 *                   nullable: true
 *                   description: >
 *                     The new refresh token; replaces the one sent. `null` when this
 *                     request duplicated a refresh that had just rotated the same token.
 *                 tokenExpiresAt:
 *                   type: string
 *                   format: date-time
 *                   description: ISO timestamp of when the new access token expires
 *                   example: "2026-05-28T12:00:00.000Z"
 *       401:
 *         description: No refresh token provided
 *       403:
 *         description: >
 *           Refresh refused. `code` is `invalid_refresh_token` (unknown, expired or
 *           signed out), `refresh_token_reused`, `account_blocked` or `account_inactive`.
 */
router.post("/refresh", handleRefreshToken);
/**
 * @swagger
 * /api/user/logout:
 *   post:
 *     summary: Sign this device out
 *     description: >
 *       Revokes this device's session: its refresh token and its access token stop
 *       working immediately. The session is identified by the refresh token (body,
 *       then cookie) or, if none is sent, by the Bearer access token. Always 204.
 *     tags:
 *       - Auth
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken:
 *                 type: string
 *                 description: Mobile clients send their refresh token here
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       204:
 *         description: Signed out
 *   get:
 *     summary: Sign this device out (deprecated — use POST)
 *     deprecated: true
 *     tags:
 *       - Auth
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       204:
 *         description: Signed out
 */
router.post("/logout", logoutUser);
router.get("/logout", logoutUser); // deprecated alias of POST
/**
 * @swagger
 * /api/user/resend-verification:
 *   post:
 *     summary: Email a new sign-up verification code
 *     description: >
 *       For an account that has not verified its email yet (login answers 403
 *       `email_unverified`). Emails a fresh 6-digit code; the previous code stops
 *       working. Codes expire after 15 minutes and allow 5 attempts. At most one
 *       code per minute per address. Always 200 with the same message, whether or
 *       not the account exists or is already verified.
 *       Rate limited to 20 requests per hour per email (429).
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "user@example.com"
 *     responses:
 *       200:
 *         description: Code sent if the account is awaiting verification
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "If that account is waiting for verification, a new code has been sent."
 *       400:
 *         description: Invalid email
 *       429:
 *         description: Too many codes requested for this email
 */
router.post("/resend-verification", codeSendLimiter, resendVerification);
/**
 * @swagger
 * /api/user/sessions:
 *   get:
 *     summary: List my signed-in devices
 *     description: >
 *       The caller's live sessions, most recently used first. `current` marks the
 *       session making this request. `lastUsedAt` moves on every token refresh.
 *     tags:
 *       - Auth
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Sessions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       _id:
 *                         type: string
 *                         example: "6650a1b2c3d4e5f6a7b8c9d0"
 *                       userAgent:
 *                         type: string
 *                         nullable: true
 *                         example: "WigoMarket/2.1 (Android 14)"
 *                       ip:
 *                         type: string
 *                         nullable: true
 *                       createdAt:
 *                         type: string
 *                         format: date-time
 *                       lastUsedAt:
 *                         type: string
 *                         format: date-time
 *                       expiresAt:
 *                         type: string
 *                         format: date-time
 *                       current:
 *                         type: boolean
 *                         example: true
 *       401:
 *         description: Not authenticated
 *   delete:
 *     summary: Sign out every other device
 *     description: Revokes all of the caller's sessions except the one making this request.
 *     tags:
 *       - Auth
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Other devices signed out
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Other devices signed out"
 *                 data:
 *                   type: object
 *                   properties:
 *                     revoked:
 *                       type: integer
 *                       example: 2
 *       401:
 *         description: Not authenticated
 */
router.get("/sessions", authMiddleware, listMySessions);
router.delete("/sessions", authMiddleware, revokeOtherSessions);
/**
 * @swagger
 * /api/user/sessions/{sessionId}:
 *   delete:
 *     summary: Sign one device out
 *     description: >
 *       Revokes one of the caller's sessions (an `_id` from GET /api/user/sessions).
 *       Revoking the current session works like logout.
 *     tags:
 *       - Auth
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sessionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Device signed out
 *       400:
 *         description: Invalid session id
 *       401:
 *         description: Not authenticated
 *       404:
 *         description: No live session with that id on this account
 */
router.delete("/sessions/:sessionId", authMiddleware, revokeMySession);
/**
 * @swagger
 * /api/user/2fa/setup:
 *   post:
 *     summary: Start turning on two-factor sign-in
 *     description: >
 *       Returns a new authenticator-app secret (`secret` to type in, `otpauthUrl`
 *       for a QR code). Nothing changes until a code from the app is confirmed
 *       with POST /api/user/2fa/enable. Required for admins in production: admin
 *       endpoints answer 403 `2fa_setup_required` until it is on.
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Secret issued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     secret: { type: string, example: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP" }
 *                     otpauthUrl: { type: string, example: "otpauth://totp/WigoMarket%3Aada%40example.com?secret=JBSW...&issuer=WigoMarket" }
 *       409:
 *         description: Already on
 */
router.post("/2fa/setup", authMiddleware, setupTwoFactor);
/**
 * @swagger
 * /api/user/2fa/enable:
 *   post:
 *     summary: Confirm two-factor setup with a code
 *     description: >
 *       Turns two-factor sign-in on and returns 10 recovery codes — show them
 *       once; each works once in place of an app code. Every other device is
 *       signed out and the account's email is told. Needs the account password
 *       or, for Google-only accounts (no password), a Google ID token from a
 *       sign-in in the last 5 minutes.
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, example: "492039" }
 *               password: { type: string, description: Required for accounts with a password }
 *               idToken: { type: string, description: Fresh Firebase Google ID token; required for Google-only accounts }
 *     responses:
 *       200:
 *         description: On
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     recoveryCodes: { type: array, items: { type: string, example: "3f9a1-c07be" } }
 *       400:
 *         description: Setup not started, or the code is wrong (`invalid_code`)
 *       401:
 *         description: Wrong password or stale Google sign-in (`reauth_failed`)
 *       409:
 *         description: Already on
 */
router.post("/2fa/enable", authMiddleware, twoFactorLimiter, enableTwoFactor);
/**
 * @swagger
 * /api/user/2fa/disable:
 *   post:
 *     summary: Turn two-factor sign-in off
 *     description: Needs a current app code (or a recovery code) and, for password accounts, the password.
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               code: { type: string }
 *               recoveryCode: { type: string }
 *               password: { type: string, format: password }
 *     responses:
 *       200:
 *         description: Off
 *       400:
 *         description: Wrong code (`invalid_code`)
 *       401:
 *         description: Wrong password
 *       409:
 *         description: Not on
 */
router.post("/2fa/disable", authMiddleware, twoFactorLimiter, disableTwoFactor);
/**
 * @swagger
 * /api/user/2fa/verify:
 *   post:
 *     summary: Second step of signing in
 *     description: >
 *       When two-factor sign-in is on, POST /api/user/login and
 *       POST /api/user/google-auth answer `{ twoFactorRequired: true, challenge,
 *       challengeExpiresAt }` instead of tokens. Send the challenge (valid 5
 *       minutes) with the app's 6-digit code — or a recovery code — to get the
 *       usual login payload. Each code works once. Limited to 10 attempts per
 *       15 minutes per account.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [challenge]
 *             properties:
 *               challenge: { type: string }
 *               code: { type: string, example: "492039" }
 *               recoveryCode: { type: string, example: "3f9a1-c07be" }
 *     responses:
 *       200:
 *         description: >
 *           Signed in — same payload as POST /api/user/login (token, refreshToken,
 *           tokenExpiresAt, …), plus `remainingRecoveryCodes` when a recovery code was used.
 *       400:
 *         description: Neither code nor recoveryCode sent
 *       401:
 *         description: >
 *           Wrong code (`invalid_code`), or the challenge is no longer valid
 *           (`challenge_expired`): expired, already used, replaced by a newer
 *           sign-in, issued before a password change, or burned after 5 wrong codes.
 *       403:
 *         description: Account blocked or inactive
 *       429:
 *         description: Too many attempts
 */
router.post("/2fa/verify", twoFactorLimiter, verifyTwoFactorLogin);

/**
 * @swagger
 * components:
 *   schemas:
 *     CartItem:
 *       type: object
 *       properties:
 *         lineId:
 *           type: string
 *           description: This line's id — use it for quantity, delete and "Add Order". A product bought in two sizes has two lines.
 *         productId: { type: string }
 *         product:
 *           $ref: '#/components/schemas/ProductCard'
 *         variant:
 *           type: object
 *           nullable: true
 *           description: The version chosen, for a product with versions; null for a single product.
 *           properties:
 *             id: { type: string, nullable: true, description: Null when the seller has withdrawn this option (see issue) }
 *             options:
 *               type: array
 *               items: { type: object, properties: { name: { type: string }, value: { type: string } } }
 *               example: [{ name: Size, value: L }, { name: Color, value: Brown }]
 *             label: { type: string, example: "L | Brown" }
 *             image: { type: string, nullable: true }
 *         count: { type: integer, example: 2 }
 *         unitPrice: { type: number, description: "Current listedPrice of the product, or of the chosen variant (NGN)", example: 5100 }
 *         compareAtUnitPrice: { type: number, nullable: true, description: 'The slashed "was" price per unit, if any' }
 *         lineTotal: { type: number, description: "unitPrice × count", example: 10200 }
 *         store:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             name: { type: string }
 *         available:
 *           type: boolean
 *           description: False when the line cannot be checked out — see `issue`. Unavailable lines are not in cartTotal.
 *         selected:
 *           type: boolean
 *           description: Ticked with "Add Order" — only selected, available lines are checked out. Unavailable lines are always false.
 *         issue:
 *           type: string
 *           nullable: true
 *           enum: [out_of_stock, insufficient_stock, unavailable, choose_option, option_unavailable]
 *         issueMessage: { type: string, nullable: true, example: "Out of stock" }
 *         maxQuantity: { type: integer, description: Units in stock (of the chosen variant) — cap the quantity stepper here, example: 8 }
 *     CartView:
 *       type: object
 *       properties:
 *         items:
 *           type: array
 *           items: { $ref: '#/components/schemas/CartItem' }
 *         itemCount: { type: integer, description: Units across available lines (the cart badge), example: 3 }
 *         lineCount: { type: integer, description: "Number of lines, available or not", example: 2 }
 *         cartTotal: { type: number, description: Total of available lines at current prices (NGN), example: 15300 }
 *         currency: { type: string, example: "NGN" }
 *         hasUnavailableItems:
 *           type: boolean
 *           description: True when some line must be removed or reduced before checkout.
 *         summary:
 *           description: The Order Summary panel — selected, available lines only, counts included. deliveryFee is null in the cart (priced at checkout).
 *           allOf:
 *             - $ref: '#/components/schemas/CheckoutSummary'
 *             - type: object
 *               properties:
 *                 canCheckout: { type: boolean, description: Enable "Go to Checkout" — at least one line selected }
 *     CartResponse:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: true }
 *         message: { type: string }
 *         data: { $ref: '#/components/schemas/CartView' }
 * /api/user/get-cart:
 *   get:
 *     summary: Get the cart
 *     description: >
 *       The signed-in user's cart, priced at current listed prices. Lines that
 *       can no longer be bought stay in the cart with `available: false` and an
 *       `issue`, and are left out of `cartTotal`. Every product card elsewhere
 *       carries `isInCart` / `cartQuantity` from this same cart.
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The cart (empty items array when there is none)
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 */
router.get("/get-cart", authMiddleware, getUserCart);
/**
 * @swagger
 * /api/user/{id}:
 *   get:
 *     summary: Get user details by ID
 *     description: Get user details by ID
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID to retrieve
 *     responses:
 *       200:
 *         description: User information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                 firstname:
 *                   type: string
 *                 lastname:
 *                   type: string
 *                 email:
 *                   type: string
 *                 mobile:
 *                   type: string
 *                 role:
 *                   type: string
 *                 image:
 *                   type: string
 *                 nickname:
 *                   type: string
 *       400:
 *         description: Invalid MongoDB ID or database operation fails
 */
/**
 * @swagger
 * /api/user/me:
 *   get:
 *     summary: Get current authenticated user's information
 *     description: |
 *       Returns the user plus role-derived data. For dispatch users,
 *       `data.user.dispatchProfile` is null until a profile is created.
 *
 *       **Rider profile fields.** For dispatch users, `data.user.nextOfKin` and
 *       `data.user.modeOfTransport` are always present so the rider "Edit
 *       profile" screen can bind to them — `{ name: null, mobile: null }` and
 *       `null` respectively when not yet filled in. Both are written back via
 *       `PUT /api/delivery-agent/account`. They are omitted for non-riders.
 *
 *       `nextOfKin.name` / `nextOfKin.mobile` are never returned as empty
 *       strings: "not set" is always `null`, including for older riders whose
 *       record holds a blank value. Clients need only check for `null`.
 *
 *       **Wallet setup flags.** `data.user.hasWallet` and
 *       `data.user.hasWithdrawalPin` let the client drive the wallet/PIN
 *       navigation flow without a separate GET /wallet call. Both are derived
 *       from a single existence query; the PIN hash is never returned.
 *
 *       IMPORTANT: `hasWithdrawalPin` is meaningless on its own — it is
 *       `false` both for a user with no wallet at all and for a user who has a
 *       wallet but has not set a PIN. Always branch on the pair:
 *
 *       | hasWallet | hasWithdrawalPin | Next screen  |
 *       |-----------|------------------|--------------|
 *       | false     | false            | Create wallet |
 *       | true      | false            | Create PIN    |
 *       | true      | true             | Enter PIN     |
 *
 *       (`hasWallet: false` with `hasWithdrawalPin: true` is not reachable.)
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Current user information with roles and permissions
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       properties:
 *                         _id:
 *                           type: string
 *                         fullName:
 *                           type: string
 *                         email:
 *                           type: string
 *                         mobile:
 *                           type: string
 *                         role:
 *                           type: array
 *                           items:
 *                             type: string
 *                         residentialAddress:
 *                           type: string
 *                         city:
 *                           type: string
 *                         state:
 *                           type: string
 *                         image:
 *                           type: string
 *                         status:
 *                           type: string
 *                         balance:
 *                           type: number
 *                         hasWallet:
 *                           type: boolean
 *                           description: >
 *                             Whether the user has created a wallet yet. Wallet
 *                             creation is optional during onboarding.
 *                         hasWithdrawalPin:
 *                           type: boolean
 *                           description: >
 *                             Whether the user has set a withdrawal PIN. Only
 *                             meaningful when hasWallet is true — see the
 *                             endpoint description for the branch table. The
 *                             PIN hash itself is never returned.
 *                         store:
 *                           type: object
 *                           description: Store information (if user is a seller)
 *                         dispatchProfile:
 *                           type: object
 *                           description: Dispatch profile (if user is dispatch)
 *                         nextOfKin:
 *                           type: object
 *                           nullable: true
 *                           description: >
 *                             Rider next of kin (dispatch users only). Always
 *                             present for riders; fields are null until set.
 *                           properties:
 *                             name:
 *                               type: string
 *                               nullable: true
 *                               example: "Chidi Okafor"
 *                             mobile:
 *                               type: string
 *                               nullable: true
 *                               example: "2348012345678"
 *                         modeOfTransport:
 *                           type: string
 *                           nullable: true
 *                           description: Rider's vehicle type (dispatch users only)
 *                           enum: [bike, motorcycle, car, van, truck, bicycle, feet, bus]
 *                     roles:
 *                       type: array
 *                       items:
 *                         type: string
 *                     activeRole:
 *                       type: string
 *                       description: Currently active role
 *                       example: "buyer"
 *                     permissions:
 *                       type: object
 *                       properties:
 *                         canSell:
 *                           type: boolean
 *                         canDispatch:
 *                           type: boolean
 *                         isAdmin:
 *                           type: boolean
 *                         isBuyer:
 *                           type: boolean
 *       404:
 *         description: User not found
 *       401:
 *         description: Unauthorized
 */
router.get("/me", authMiddleware, getCurrentUser);

router.get("/:id", authMiddleware, isAdmin, can("users.read"), getAUser);
/**
 * @swagger
 * /api/user/edit-user:
 *   put:
 *     summary: Update the signed-in user's profile (partial)
 *     description: |
 *       Send only the fields you want to change; at least one is required.
 *       Fields not listed here (role, status, password...) are ignored — use
 *       the dedicated endpoints for those.
 *
 *       **Email changes are verified.** A new `email` is not applied straight
 *       away: it is stored as `pendingEmail` and a 6-digit code is emailed to
 *       the new address (valid 15 minutes). The change takes effect once the
 *       code is sent to `POST /api/user/verify-email-change`. Until then the
 *       old email stays the login email. Sending the current email is a no-op.
 *
 *       To resend the code, call `POST /api/user/resend-email-change-code`
 *       (sending the same new `email` here again also works). Either way the
 *       earlier code stops working. At most one code per address per minute,
 *       across both endpoints.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               firstname:
 *                 type: string
 *               lastname:
 *                 type: string
 *               fullName:
 *                 type: string
 *               email:
 *                 type: string
 *                 format: email
 *                 description: Starts a verified email change (see above)
 *               mobile:
 *                 type: string
 *                 description: Must not belong to another account
 *               address:
 *                 type: string
 *               image:
 *                 type: string
 *                 description: Cloudinary URL from POST /api/upload/signature (folder profiles)
 *               nickname:
 *                 type: string
 *           example:
 *             nickname: "Dee"
 *             mobile: "2348012345678"
 *     responses:
 *       200:
 *         description: |
 *           The updated user (credentials and reset tokens are never included),
 *           plus `emailChangePending` and `message`.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                 firstname:
 *                   type: string
 *                 lastname:
 *                   type: string
 *                 fullName:
 *                   type: string
 *                 email:
 *                   type: string
 *                   description: The verified email (unchanged until the code is confirmed)
 *                 pendingEmail:
 *                   type: string
 *                   nullable: true
 *                   description: New email awaiting verification
 *                 mobile:
 *                   type: string
 *                 address:
 *                   type: string
 *                 image:
 *                   type: string
 *                 nickname:
 *                   type: string
 *                 emailChangePending:
 *                   type: boolean
 *                 codeRetryAfter:
 *                   type: integer
 *                   description: >
 *                     Present when no code was sent because one went to this
 *                     address less than a minute ago; seconds until another can
 *                     be requested. The earlier code still works.
 *                 message:
 *                   type: string
 *       400:
 *         description: No fields sent, a field is invalid, or the mobile/email is already in use
 *       401:
 *         description: Unauthorized
 */
router.put("/edit-user", authMiddleware, updateAUser);
/**
 * @swagger
 * /api/user/verify-email-change:
 *   post:
 *     summary: Confirm a pending email change
 *     description: |
 *       Completes the change started by `PUT /api/user/edit-user`. The code was
 *       sent to the new address. On success `email` becomes the new address
 *       (used for login from now on) and `pendingEmail` is cleared.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code:
 *                 type: string
 *                 example: "482913"
 *     responses:
 *       200:
 *         description: Email updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     email:
 *                       type: string
 *       400:
 *         description: >
 *           No change pending, wrong code, or code expired. After 5 wrong codes
 *           the code is destroyed ("Too many incorrect attempts") and a new one
 *           must be requested.
 *       429:
 *         description: More than 20 verify/resend calls in an hour
 *       401:
 *         description: Unauthorized
 *       409:
 *         description: The new email was registered by someone else in the meantime; the pending change is cancelled
 */
router.post("/verify-email-change", authMiddleware, emailChangeLimiter, verifyEmailChange);
/**
 * @swagger
 * /api/user/resend-email-change-code:
 *   post:
 *     summary: Resend the code for a pending email change
 *     description: |
 *       Sends a new 6-digit code to the pending address set by
 *       `PUT /api/user/edit-user`. The previous code stops working and the
 *       15-minute expiry restarts. At most one code per minute; sooner calls
 *       get 429 with `retryAfter` (seconds) and a `Retry-After` header.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: New code sent
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: A new code has been sent to new@example.com
 *                 data:
 *                   type: object
 *                   properties:
 *                     pendingEmail:
 *                       type: string
 *       400:
 *         description: No email change is pending
 *       401:
 *         description: Unauthorized
 *       429:
 *         description: A code was sent less than a minute ago, or more than 20 verify/resend calls in an hour
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                 retryAfter:
 *                   type: integer
 *                   example: 42
 */
router.post("/resend-email-change-code", authMiddleware, emailChangeLimiter, resendEmailChangeCode);
/**
 * @swagger
 * /api/user/update-password:
 *   put:
 *     summary: Change the signed-in user's password
 *     description: |
 *       Requires the current password. On success every existing session is
 *       signed out: access tokens issued before the change get 401 on their
 *       next request (WebSocket connections using them are refused), and the
 *       old refresh token can no longer be used.
 *
 *       The caller's own tokens are retired too, so the response carries a new
 *       pair — the same shape as login. Replace both tokens on the client. The
 *       refresh token is also set as the `refreshToken` cookie for web clients.
 *
 *       Google accounts that have never set a password get a 400 and should use
 *       `POST /api/user/forgot-password-token` instead.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [currentPassword, newPassword]
 *             properties:
 *               currentPassword:
 *                 type: string
 *                 format: password
 *                 example: "oldPassword123"
 *               newPassword:
 *                 type: string
 *                 format: password
 *                 minLength: 6
 *                 description: Must differ from the current password
 *                 example: "newSecurePassword123"
 *     responses:
 *       200:
 *         description: Password updated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Password updated"
 *                 token:
 *                   type: string
 *                   description: New access token; the one used for this request no longer works
 *                 refreshToken:
 *                   type: string
 *                   description: New refresh token; replaces the one the client held before
 *                 tokenExpiresAt:
 *                   type: string
 *                   format: date-time
 *                   description: When `token` expires
 *       400:
 *         description: Missing fields, new password too short or same as the current one, or the account has no password
 *       401:
 *         description: Not signed in, or the current password is incorrect
 */
router.put("/update-password", authMiddleware, updatePassword);
/**
 * @swagger
 * /api/user/me:
 *   delete:
 *     summary: Delete my account
 *     description: |
 *       Permanently deletes the signed-in user's account. This cannot be undone.
 *
 *       **Confirmation.** Password accounts send `password`. Google sign-in
 *       accounts send a fresh Firebase `idToken` (or a password if they have set one).
 *
 *       **Refused (409) while anything is outstanding**, with the reasons in
 *       `data.blockers`:
 *       - `open_orders_as_buyer` — orders you placed that are not delivered/cancelled
 *       - `open_orders_as_seller` — your store's orders that are not delivered/cancelled
 *       - `open_deliveries` — deliveries assigned to you that are not finished
 *       - `open_refunds` — refund requests (yours, or against your store) still open
 *       - `wallet_balance` — your wallet balance is above zero; withdraw it first
 *       - `pending_withdrawal` — a withdrawal has not completed yet
 *
 *       **What happens.** Your name, contact details, addresses, photo, cart and
 *       device tokens are erased and your email and phone number are released.
 *       All sessions stop working immediately. Your store is suspended and its
 *       products hidden; a rider profile is suspended; your wallet is closed.
 *       Past orders and payment records are kept (anonymised), as other users
 *       and accounting depend on them.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               password:
 *                 type: string
 *                 description: Current password (password accounts)
 *               idToken:
 *                 type: string
 *                 description: Fresh Firebase ID token (Google sign-in accounts)
 *               reason:
 *                 type: string
 *                 maxLength: 500
 *                 description: Optional reason, kept for internal review
 *           example:
 *             password: "MyPassword123!"
 *             reason: "I no longer use the app"
 *     responses:
 *       200:
 *         description: Account deleted
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                   example: Your account has been deleted
 *       401:
 *         description: Missing/incorrect password or Google token, or not signed in
 *       409:
 *         description: Something is still outstanding
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     blockers:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           code:
 *                             type: string
 *                             enum: [open_orders_as_buyer, open_orders_as_seller, open_deliveries, open_refunds, wallet_balance, pending_withdrawal]
 *                           message:
 *                             type: string
 */
router.delete("/me", authMiddleware, deleteMyAccount);
/**
 * @route DELETE /delete/:id
 * @description Delete user by ID
 * @access Private, Admin only
 * @param {string} req.params.id - User ID to delete (required)
 * @returns {Object} - Deletion result
 * @throws {Error} - Throws error if deletion fails
 */
/**
 * @swagger
 * /api/user/delete/{id}:
 *   delete:
 *     summary: Delete a user (admin)
 *     description: |
 *       Same outcome as `DELETE /api/user/me`: the account is anonymised rather
 *       than removed, so past orders and payment records still resolve. Their
 *       details are erased, sessions end, email/mobile are released; their
 *       shop is suspended and products hidden, rider profile suspended and
 *       wallet closed.
 *
 *       Refused (409) while the user has unfinished orders or deliveries, open
 *       refunds, a wallet balance or a pending withdrawal (codes as in
 *       `DELETE /api/user/me`). Block the user meanwhile with
 *       `PUT /api/user/block-user/{id}`. Requires the admin role to be active.
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID to delete
 *     responses:
 *       200:
 *         description: User deleted
 *       400:
 *         description: Malformed id, or an admin trying to delete their own account
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     _id:
 *                       type: string
 *       403:
 *         description: Not an admin with users.manage, or the target is an admin and the caller isn't a super admin
 *       404:
 *         description: User not found or already deleted
 *       409:
 *         description: Something is still outstanding (see data.blockers)
 */
router.delete("/delete/:id", authMiddleware, isAdmin, can("users.manage"), deleteAUser);
/**
 * @swagger
 * /api/user/block-user/{id}:
 *   put:
 *     summary: Block user by setting their isBlocked status to true
 *     description: Block user by setting their isBlocked status to true
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID to block
 *     responses:
 *       200:
 *         description: Updated user information with blocked status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                 firstname:
 *                   type: string
 *                 lastname:
 *                   type: string
 *                 email:
 *                   type: string
 *                 mobile:
 *                   type: string
 *                 role:
 *                   type: string
 *                 isBlocked:
 *                   type: boolean
 *       400:
 *         description: Invalid MongoDB ID or database operation fails
 *       403:
 *         description: Not an admin with users.manage, or the target is an admin and the caller isn't a super admin
 */
router.put("/block-user/:id", authMiddleware, isAdmin, can("users.manage"), blockUser);
/**
 * @swagger
 * /api/user/unblock-user/{id}:
 *   put:
 *     summary: Unblock user by setting their isBlocked status to false
 *     description: Unblock user by setting their isBlocked status to false
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: User ID to unblock
 *     responses:
 *       200:
 *         description: Updated user information with unblocked status
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 _id:
 *                   type: string
 *                 firstname:
 *                   type: string
 *                 lastname:
 *                   type: string
 *                 email:
 *                   type: string
 *                 mobile:
 *                   type: string
 *                 role:
 *                   type: string
 *                 isBlocked:
 *                   type: boolean
 *       400:
 *         description: Invalid MongoDB ID or database operation fails
 *       403:
 *         description: Not an admin with users.manage, or the target is an admin and the caller isn't a super admin
 */
router.put("/unblock-user/:id", authMiddleware, isAdmin, can("users.manage"), unblockUser);
/**
 * @swagger
 * /api/user/update-cart:
 *   put:
 *     summary: Set a cart line's quantity
 *     description: >
 *       Sets the quantity of a cart line. `newCount` 0 removes it. Send
 *       `lineId`; `productId` still works while that product has a single line
 *       (409 `line_ambiguous` otherwise).
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [newCount]
 *             properties:
 *               lineId: { type: string }
 *               productId: { type: string, description: "Instead of lineId, for a product with one line" }
 *               newCount: { type: integer, minimum: 0, example: 3 }
 *     responses:
 *       200:
 *         description: The cart after the change
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 *       400:
 *         description: Invalid input, or more than is in stock
 *       404:
 *         description: Line not in cart
 *       409:
 *         description: productId matches several lines — send lineId
 */
router.put("/update-cart", authMiddleware, updateCart);
/**
 * @swagger
 * /api/user/add-cart:
 *   post:
 *     summary: Add to cart
 *     description: |
 *       Adds `count` units on top of any already in the cart. The shop is
 *       taken from the product. Returns the whole cart; the product's card
 *       state is `isInCart: true` with the new `cartQuantity` (summed across
 *       its lines). The legacy body `{ product: { _id, count } }` is still
 *       accepted.
 *
 *       **Products with versions** (`hasVariants: true`, `productType:
 *       variable`) need the buyer's choice: send `variantId` (an
 *       `inventory.variants[].id` from GET /api/product/{id}) or `options`
 *       (`{ "Size": "L", "Color": "Brown" }` or `[{ name, value }]`). Each
 *       combination is its own cart line with its own price and stock; adding
 *       the same combination again adds to that line. Without a choice → 400
 *       `variant_required`; a combination the seller does not sell → 400
 *       `variant_not_found`. On the product page, grey out values with no
 *       in-stock variant for the other values already chosen
 *       (`variants[].inStock`).
 *
 *       `select: true` also ticks "Add Order" on the line (e.g. a "Buy now"
 *       button that goes straight to checkout).
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [productId]
 *             properties:
 *               productId: { type: string }
 *               count: { type: integer, minimum: 1, default: 1 }
 *               variantId: { type: string, description: Products with versions — the chosen variant }
 *               options:
 *                 description: Products with versions — instead of variantId
 *                 oneOf:
 *                   - type: object
 *                     additionalProperties: { type: string }
 *                     example: { Size: L, Color: Brown }
 *                   - type: array
 *                     items: { type: object, properties: { name: { type: string }, value: { type: string } } }
 *               select: { type: boolean, default: false }
 *     responses:
 *       200:
 *         description: The cart after the change
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 *       400:
 *         description: Invalid input, out of stock, more than is in stock, or a missing/unknown variant (code variant_required / variant_not_found)
 *       404:
 *         description: Product not found or not on the storefront
 */
router.post("/add-cart", authMiddleware, addToCart2);
/**
 * @swagger
 * /api/user/empty-cart:
 *   post:
 *     summary: Empty the cart
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The cart after the change
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 */
router.post("/empty-cart", authMiddleware, emptyCart);

/**
 * @swagger
 * /api/user/cart/{productId}:
 *   delete:
 *     summary: Remove from the cart
 *     description: >
 *       Pass a `lineId` to remove that line, or a `productId` to remove every
 *       line of that product. Idempotent — removing something not in the cart
 *       returns 200.
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: productId
 *         required: true
 *         description: A cart lineId or a productId
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The cart after the change
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 */
router.delete("/cart/:productId", authMiddleware, removeFromCart);
/**
 * @swagger
 * /api/user/cart/selection:
 *   patch:
 *     summary: Add Order / Remove Order
 *     description: |
 *       Ticks (`selected: true`, "Add Order") or unticks ("Remove Order")
 *       cart lines for checkout. Only selected lines are ordered; after a
 *       successful order just those lines leave the cart. New lines start
 *       unselected (unless added with `select: true`). `summary` in the
 *       response covers the selected lines, counts included.
 *
 *       Send `lineIds`, or `all: true` for "select all" / "clear". A line that
 *       cannot be bought (out of stock, …) cannot be selected: 400 with its
 *       issue as `code` (`all: true` just skips it).
 *     tags:
 *       - Cart
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [selected]
 *             properties:
 *               lineIds: { type: array, items: { type: string }, maxItems: 200 }
 *               all: { type: boolean }
 *               selected: { type: boolean }
 *           examples:
 *             addOrder: { value: { lineIds: ["66fa0b1e9b1e8a0012ab3333"], selected: true } }
 *             removeOrder: { value: { lineIds: ["66fa0b1e9b1e8a0012ab3333"], selected: false } }
 *             selectAll: { value: { all: true, selected: true } }
 *     responses:
 *       200:
 *         description: The cart after the change
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/CartResponse' }
 *       400:
 *         description: Invalid body, or a line that cannot be bought
 *       404:
 *         description: A lineId is not in the cart
 */
router.patch("/cart/selection", authMiddleware, setCartSelection);
/**
 * @swagger
 * /api/user/verify:
 *   post:
 *     summary: Verify email OTP — activates account and returns auth tokens
 *     description: >
 *       Submits the verification code that was emailed after registration.
 *       On success the account status changes from `pending` to `active` and a
 *       full auth payload is returned — the user is immediately logged in with
 *       no separate login call required. This is the correct place to obtain
 *       the first access token, including for sellers and riders who need to
 *       authenticate during the post-registration onboarding steps (e.g. wallet
 *       creation). The refresh token is also set as an HTTP-only cookie for
 *       web clients.
 *
 *       The account's password is required with the code: the code proves the
 *       inbox, the password proves the caller set up the account. If someone else
 *       signed up with this email, the owner gets 401 `password_mismatch` and must
 *       reset the password (forgot-password-token → verify-reset-token →
 *       reset-password), request a new code, then verify with the new password.
 *
 *       Codes expire after 15 minutes; 5 wrong codes destroy it. Request a new one
 *       with POST /api/user/resend-verification. Rate limited to 20 checks per hour
 *       per email (429).
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - code
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 description: The same email used during registration
 *               password:
 *                 type: string
 *                 format: password
 *                 description: The password chosen at registration
 *                 example: "user@example.com"
 *               code:
 *                 type: string
 *                 description: The 6-digit verification code sent to the email inbox
 *                 example: "482913"
 *     responses:
 *       200:
 *         description: Email verified — account is active and user is logged in
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 msg:
 *                   type: string
 *                   example: "Email verified successfully"
 *                 _id:
 *                   type: string
 *                   description: The user's unique ID
 *                   example: "665f1a2b3c4d5e6f7a8b9c0d"
 *                 role:
 *                   type: array
 *                   description: All roles assigned to this user
 *                   items:
 *                     type: string
 *                   example: ["seller"]
 *                 activeRole:
 *                   type: string
 *                   description: The role currently in use
 *                   example: "seller"
 *                 token:
 *                   type: string
 *                   description: "JWT access token — include as `Authorization: Bearer <token>` on authenticated requests. Valid for 1 day."
 *                   example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                 refreshToken:
 *                   type: string
 *                   description: >
 *                     Opaque refresh token used to silently renew the access token. Valid for
 *                     30 days from its last use; it changes on every POST /api/user/refresh, so
 *                     always store the newest one. Also set as an HTTP-only cookie for web
 *                     clients. Mobile clients must store this securely and send it in the body
 *                     of POST /api/user/refresh.
 *                   example: "Qm9vdHN0cmFwLXJlZnJlc2gtdG9rZW4tZXhhbXBsZQ"
 *                 tokenExpiresAt:
 *                   type: string
 *                   format: date-time
 *                   description: >
 *                     ISO 8601 timestamp of when the access token expires.
 *                     Use this to schedule silent refresh on the client side
 *                     (recommended: call POST /api/user/refresh ~60 seconds before expiry).
 *                   example: "2026-05-28T12:00:00.000Z"
 *       400:
 *         description: >
 *           Code rejected. `code` is `invalid` (wrong, expired or already used),
 *           `expired`, or `too_many_attempts` (the code was destroyed — request a new one).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 code:
 *                   type: string
 *                   enum: [invalid, expired, too_many_attempts]
 *                 msg:
 *                   type: string
 *                   example: "Invalid or expired code"
 *                 message:
 *                   type: string
 *                   example: "Invalid or expired code"
 *       404:
 *         description: No pending account found for this email
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 msg:
 *                   type: string
 *                   example: "User not found"
 *       401:
 *         description: >
 *           `code: "password_mismatch"` — the code is right but the password is not
 *           the account's. Reset the password, then verify with a new code.
 *       403:
 *         description: The account is blocked or deactivated
 *       429:
 *         description: Too many attempts for this email
 */
router.post("/verify", codeCheckLimiter, verifyOtp);

/**
 * @swagger
 * /api/user/change-role:
 *   put:
 *     summary: Change user's active role
 *     description: Change the user's currently active role to one of their assigned roles
 *     tags:
 *       - Users
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - role
 *             properties:
 *               role:
 *                 type: string
 *                 enum: [seller, buyer, dispatch, admin]
 *                 description: New active role to set
 *                 example: "seller"
 *     responses:
 *       200:
 *         description: Active role updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Active role updated successfully"
 *                 data:
 *                   type: object
 *                   properties:
 *                     user:
 *                       type: object
 *                       properties:
 *                         _id:
 *                           type: string
 *                         fullName:
 *                           type: string
 *                         email:
 *                           type: string
 *                         mobile:
 *                           type: string
 *                         role:
 *                           type: array
 *                           items:
 *                             type: string
 *                         activeRole:
 *                           type: string
 *                     activeRole:
 *                       type: string
 *                     roles:
 *                       type: array
 *                       items:
 *                         type: string
 *       400:
 *         description: Invalid role or user doesn't have permission for that role
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "You don't have permission to switch to this role"
 *       401:
 *         description: Unauthorized
 */
router.put("/change-role", authMiddleware, changeActiveRole);

/**
 * @swagger
 * /api/user/google-auth:
 *   post:
 *     summary: Authenticate with Google using Firebase ID token
 *     description: >
 *       Signs in (or signs up as a buyer) with a Firebase ID token from Google
 *       sign-in and starts a session for this device, like POST /api/user/login.
 *       The token's email must be verified by Firebase (403 `email_unverified`
 *       otherwise). An existing active account with the same email is linked to
 *       the Google account. An account still awaiting email verification is
 *       activated as a fresh Google buyer account: its password, roles and
 *       profile are discarded, since nobody had proved they own the address.
 *
 *       With two-factor sign-in on, the 200 answer is `{ twoFactorRequired: true,
 *       challenge, challengeExpiresAt }` with no tokens; finish with
 *       POST /api/user/2fa/verify.
 *     tags:
 *       - Auth
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - idToken
 *             properties:
 *               idToken:
 *                 type: string
 *                 description: Firebase ID token from Google authentication
 *                 example: "eyJhbGciOiJSUzI1NiIsImtpZCI6IjE2NzEwMjQ4NzQ..."
 *     responses:
 *       200:
 *         description: Google authentication successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Google authentication successful"
 *                 data:
 *                   type: object
 *                   properties:
 *                     _id:
 *                       type: string
 *                       example: "64f8a1b2c3d4e5f6a7b8c9d0"
 *                     fullName:
 *                       type: string
 *                       example: "John Doe"
 *                     email:
 *                       type: string
 *                       example: "john.doe@gmail.com"
 *                     image:
 *                       type: string
 *                       example: "https://lh3.googleusercontent.com/a/..."
 *                     role:
 *                       type: array
 *                       items:
 *                         type: string
 *                       example: ["buyer"]
 *                     activeRole:
 *                       type: string
 *                       example: "buyer"
 *                     status:
 *                       type: string
 *                       example: "active"
 *                     token:
 *                       type: string
 *                       example: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
 *                     refreshToken:
 *                       type: string
 *                       description: Same as POST /api/user/login — store it for POST /api/user/refresh.
 *                     tokenExpiresAt:
 *                       type: string
 *                       format: date-time
 *                     isGoogleAuth:
 *                       type: boolean
 *                       example: true
 *       400:
 *         description: Missing ID token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "ID token is required"
 *       401:
 *         description: Invalid Google ID token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Invalid Google ID token"
 *       403:
 *         description: >
 *           `code` is `email_unverified` (the Google email is not verified),
 *           `account_blocked`, or `account_inactive`.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 code:
 *                   type: string
 *                   example: "account_blocked"
 *                 message:
 *                   type: string
 *                   example: "User account is blocked"
 */
router.post("/google-auth", googleAuth);

module.exports = router;
