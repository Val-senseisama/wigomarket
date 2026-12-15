const express = require("express");
const router = express.Router();
const {
  createWallet,
  getWallet,
  addBankAccount,
  editBankAccount,
  setDefaultBankAccount,
  deleteBankAccount,
  requestWithdrawal,
  getWithdrawalHistory,
  getWalletStats,
  getEarningsOverview,
  createWithdrawalPin,
  changeWithdrawalPin,
  forgotWithdrawalPin,
  verifyWithdrawalPinReset,
  resetWithdrawalPin,
} = require("../controllers/wallet");
const {
  getTransactionHistory,
  getVATSummary,
  reverseTransaction
} = require("../controllers/transactionController");
// Admin withdrawal endpoints (pending / process / stats) live in routes/adminRouter.js
const receiptService = require("../services/receiptService");
const Transaction = require("../models/transactionModel");
const User = require("../models/userModel");
const Wallet = require("../models/walletModel");
const { WITHDRAWAL, amountsOf } = require("../services/withdrawalPayoutService");
const { authMiddleware, isAdmin, requirePermission: can } = require("../middleware/authMiddleware");

/**
 * @swagger
 * components:
 *   schemas:
 *     Wallet:
 *       type: object
 *       properties:
 *         _id:
 *           type: string
 *           description: Wallet ID
 *         user:
 *           type: string
 *           description: User ID
 *         balance:
 *           type: number
 *           description: Current wallet balance
 *         currency:
 *           type: string
 *           enum: [NGN, USD, EUR]
 *           description: Wallet currency
 *         status:
 *           type: string
 *           enum: [active, suspended, frozen, closed]
 *           description: Wallet status
 *         bankAccounts:
 *           type: array
 *           maxItems: 3
 *           description: Up to 3 saved bank accounts; one is marked as default
 *           items:
 *             type: object
 *             properties:
 *               _id:
 *                 type: string
 *               accountName:
 *                 type: string
 *               accountNumber:
 *                 type: string
 *               bankName:
 *                 type: string
 *               phoneNumber:
 *                 type: string
 *               isDefault:
 *                 type: boolean
 *               isVerified:
 *                 type: boolean
 *         limits:
 *           type: object
 *           properties:
 *             dailyWithdrawal:
 *               type: number
 *             monthlyWithdrawal:
 *               type: number
 *             minimumBalance:
 *               type: number
 *         withdrawalStats:
 *           type: object
 *           properties:
 *             dailyWithdrawn:
 *               type: object
 *               properties:
 *                 amount:
 *                   type: number
 *                 date:
 *                   type: string
 *                   format: date
 *             monthlyWithdrawn:
 *               type: object
 *               properties:
 *                 amount:
 *                   type: number
 *                 month:
 *                   type: string
 *         metadata:
 *           type: object
 *           properties:
 *             lastTransactionAt:
 *               type: string
 *               format: date
 *             totalEarnings:
 *               type: number
 *             totalWithdrawals:
 *               type: number
 *             totalCommissions:
 *               type: number
 *             totalVATCollected:
 *               type: number
 *         createdAt:
 *           type: string
 *           format: date
 *         updatedAt:
 *           type: string
 *           format: date
 *     
 *     Transaction:
 *       type: object
 *       properties:
 *         _id:
 *           type: string
 *           description: Transaction ID
 *         transactionId:
 *           type: string
 *           description: Unique transaction identifier
 *         reference:
 *           type: string
 *           description: Transaction reference
 *         type:
 *           type: string
 *           enum: [order_payment, order_refund, platform_commission, vendor_commission, dispatch_commission, vat_collection, vat_remittance, wallet_deposit, wallet_withdrawal, wallet_transfer, payment_processing_fee, bank_transfer_fee, system_adjustment, reconciliation]
 *           description: Transaction type
 *         entries:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               account:
 *                 type: string
 *                 enum: [cash_account, bank_account, wallet_vendor, wallet_dispatch, wallet_platform, accounts_receivable, accounts_payable, vat_payable, commission_payable, platform_revenue, commission_revenue, vat_revenue, payment_processing_fees, bank_transfer_fees, operating_expenses]
 *               userId:
 *                 type: string
 *               debit:
 *                 type: number
 *               credit:
 *                 type: number
 *               description:
 *                 type: string
 *         totalAmount:
 *           type: number
 *           description: Total transaction amount (sum of debits). For a wallet withdrawal this is amount + fee — everything that left the wallet.
 *         currency:
 *           type: string
 *           enum: [NGN, USD, EUR]
 *         vat:
 *           type: object
 *           properties:
 *             rate:
 *               type: number
 *             amount:
 *               type: number
 *             responsibility:
 *               type: string
 *               enum: [platform, vendor]
 *             collected:
 *               type: boolean
 *             remitted:
 *               type: boolean
 *         commission:
 *           type: object
 *           properties:
 *             platformRate:
 *               type: number
 *             platformAmount:
 *               type: number
 *             vendorAmount:
 *               type: number
 *             dispatchAmount:
 *               type: number
 *         status:
 *           type: string
 *           enum: [pending, processing, completed, failed, cancelled, reversed, abandoned]
 *         payout:
 *           $ref: '#/components/schemas/WithdrawalPayout'
 *         createdAt:
 *           type: string
 *           format: date
 *         updatedAt:
 *           type: string
 *           format: date
 *
 *     WithdrawalPayout:
 *       type: object
 *       description: |
 *         Provider transfer for a wallet withdrawal; absent until an admin approves it.
 *         The withdrawal stays `pending` while `status` is `in_transit`.
 *       properties:
 *         status:
 *           type: string
 *           enum: [in_transit, succeeded, failed, reversed, rejected]
 *           description: |
 *             `in_transit` — sent, awaiting the provider's confirmation;
 *             `succeeded` — paid; `failed` / `reversed` — amount + fee returned to the wallet;
 *             `rejected` — the provider refused to start it, nothing moved
 *         provider:
 *           type: string
 *           enum: [monnify, flutterwave]
 *         reference:
 *           type: string
 *           description: Our payout reference, `WD_<transactionId>` (`…_R<n>` on a retry)
 *         providerStatus:
 *           type: string
 *           nullable: true
 *         message:
 *           type: string
 *           nullable: true
 *         attempts:
 *           type: integer
 *         initiatedAt:
 *           type: string
 *           format: date-time
 *         settledAt:
 *           type: string
 *           format: date-time
 *
 *     WithdrawalHistoryItem:
 *       allOf:
 *         - $ref: '#/components/schemas/Transaction'
 *         - type: object
 *           properties:
 *             amount:
 *               type: number
 *               description: What the bank account receives
 *             fee:
 *               type: number
 *               description: Withdrawal fee kept by the platform
 *             totalDeduction:
 *               type: number
 *               description: amount + fee — what left the wallet (equals totalAmount)
 *     
 *     BankAccount:
 *       type: object
 *       required:
 *         - accountName
 *         - accountNumber
 *         - bankName
 *         - phoneNumber
 *       properties:
 *         accountName:
 *           type: string
 *           description: Account holder name
 *         accountNumber:
 *           type: string
 *           description: Bank account number
 *         bankName:
 *           type: string
 *           description: Bank name
 *         phoneNumber:
 *           type: string
 *           description: Phone number linked to the bank account
 *
 *     WalletCreateRequest:
 *       type: object
 *       required:
 *         - accountName
 *         - accountNumber
 *         - bankName
 *         - phoneNumber
 *       properties:
 *         accountName:
 *           type: string
 *           description: Account holder name
 *         accountNumber:
 *           type: string
 *           description: Bank account number
 *         bankName:
 *           type: string
 *           description: Bank name
 *         phoneNumber:
 *           type: string
 *           description: Phone number linked to the bank account
 *
 *     WithdrawalPin:
 *       type: object
 *       required:
 *         - pin
 *       properties:
 *         pin:
 *           type: string
 *           pattern: '^\d{4,6}$'
 *           description: 4 to 6 digit numeric withdrawal PIN
 *     
 *     WithdrawalRequest:
 *       type: object
 *       required:
 *         - amount
 *       properties:
 *         amount:
 *           type: number
 *           minimum: 1
 *           description: Withdrawal amount
 *     
 *     WalletStats:
 *       type: object
 *       properties:
 *         currentBalance:
 *           type: number
 *         totalEarnings:
 *           type: number
 *         totalWithdrawals:
 *           type: number
 *         totalCommissions:
 *           type: number
 *         totalVATCollected:
 *           type: number
 *         withdrawalLimits:
 *           type: object
 *           properties:
 *             daily:
 *               type: number
 *             monthly:
 *               type: number
 *             dailyUsed:
 *               type: number
 *             monthlyUsed:
 *               type: number
 *         transactionCount:
 *           type: number
 *         lastTransactionAt:
 *           type: string
 *           format: date
 *         canWithdraw:
 *           type: boolean
 *     
 *     VATSummary:
 *       type: object
 *       properties:
 *         period:
 *           type: object
 *           properties:
 *             startDate:
 *               type: string
 *               format: date
 *             endDate:
 *               type: string
 *               format: date
 *         summary:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               _id:
 *                 type: string
 *                 enum: [platform, vendor]
 *               totalVATCollected:
 *                 type: number
 *               totalTransactions:
 *                 type: number
 *               totalAmount:
 *                 type: number
 *         totalVATCollected:
 *           type: number
 *         totalTransactions:
 *           type: number
 */

/**
 * @swagger
 * tags:
 *   - name: Wallet
 *     description: Wallet management operations
 *   - name: Transactions
 *     description: Transaction ledger and audit operations
 */

// Wallet Routes

/**
 * @swagger
 * /api/wallet/create:
 *   post:
 *     tags: [Wallet]
 *     summary: Create a new wallet with an initial bank account (wallet section flow)
 *     description: >
 *       Creates a wallet for the authenticated user and stores the provided bank
 *       account as the default. This endpoint is used when the user manually sets
 *       up a wallet from the wallet section. During registration, wallets are
 *       created automatically without bank details.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WalletCreateRequest'
 *     responses:
 *       201:
 *         description: Wallet created successfully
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
 *                   $ref: '#/components/schemas/Wallet'
 *       400:
 *         description: User already has a wallet or missing fields
 *       401:
 *         description: Unauthorized
 */
router.post("/wallet/create", authMiddleware, createWallet);

/**
 * @swagger
 * /api/wallet:
 *   get:
 *     tags: [Wallet]
 *     summary: Get user's wallet information
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Wallet information retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   allOf:
 *                     - $ref: '#/components/schemas/Wallet'
 *                     - type: object
 *                       properties:
 *                         hasWithdrawalPin:
 *                           type: boolean
 *                           description: >
 *                             Whether the user has set a withdrawal PIN. Lets the UI
 *                             branch between the "create PIN" and "enter PIN" flows
 *                             without a separate call. The PIN hash itself is never
 *                             returned.
 *       404:
 *         description: Wallet not found
 *       401:
 *         description: Unauthorized
 */
router.get("/wallet", authMiddleware, getWallet);

/**
 * @swagger
 * /api/wallet/bank-account:
 *   post:
 *     tags: [Wallet]
 *     summary: Add a bank account to the wallet (max 3)
 *     description: >
 *       Adds a new bank account to the user's wallet. A wallet can hold up to 3
 *       bank accounts. The first account added is automatically set as the default.
 *       Use PUT /api/wallet/bank-account/{accountId}/default to change which account
 *       is the default at any time.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/BankAccount'
 *     responses:
 *       200:
 *         description: Bank account added successfully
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
 *                     bankAccounts:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/BankAccount'
 *       400:
 *         description: Max 3 accounts reached, duplicate account number, or missing fields
 *       404:
 *         description: Wallet not found
 *       401:
 *         description: Unauthorized
 */
router.post("/wallet/bank-account", authMiddleware, addBankAccount);

/**
 * @swagger
 * /api/wallet/bank-account/{accountId}:
 *   put:
 *     tags: [Wallet]
 *     summary: Edit the details of an existing bank account
 *     description: >
 *       Updates the details of a saved bank account. This is a partial update —
 *       send only the fields you want to change. It does not add an account, so
 *       the 3-account limit is unaffected, but changing the account number is
 *       still rejected if it collides with another of your saved accounts.
 *       Changing the account number, bank name or bank code resets the account's
 *       verified status. To change which account is the default, use
 *       PUT /api/wallet/bank-account/{accountId}/default instead.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: accountId
 *         required: true
 *         schema:
 *           type: string
 *         description: The _id of the bank account subdocument
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               accountName:
 *                 type: string
 *               accountNumber:
 *                 type: string
 *               bankName:
 *                 type: string
 *               bankCode:
 *                 type: string
 *               phoneNumber:
 *                 type: string
 *     responses:
 *       200:
 *         description: Bank account updated successfully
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
 *                     bankAccounts:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/BankAccount'
 *       400:
 *         description: No editable fields provided, empty required field, or duplicate account number
 *       404:
 *         description: Wallet or bank account not found
 *       401:
 *         description: Unauthorized
 */
router.put("/wallet/bank-account/:accountId", authMiddleware, editBankAccount);

/**
 * @swagger
 * /api/wallet/bank-account/{accountId}/default:
 *   put:
 *     tags: [Wallet]
 *     summary: Set a bank account as the default for withdrawals
 *     description: >
 *       Marks the specified bank account as the default. All withdrawals are
 *       processed to the default account. Any previously set default is unset.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: accountId
 *         required: true
 *         schema:
 *           type: string
 *         description: The _id of the bank account subdocument
 *     responses:
 *       200:
 *         description: Default bank account updated successfully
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
 *                     bankAccounts:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/BankAccount'
 *       404:
 *         description: Wallet or bank account not found
 *       401:
 *         description: Unauthorized
 */
router.put("/wallet/bank-account/:accountId/default", authMiddleware, setDefaultBankAccount);

/**
 * @swagger
 * /api/wallet/bank-account/{accountId}:
 *   delete:
 *     tags: [Wallet]
 *     summary: Remove a bank account from the wallet
 *     description: >
 *       Removes a bank account. The default account cannot be deleted while other
 *       accounts exist — set another as default first. The last remaining account
 *       cannot be deleted.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: accountId
 *         required: true
 *         schema:
 *           type: string
 *         description: The _id of the bank account subdocument
 *     responses:
 *       200:
 *         description: Bank account removed successfully
 *       400:
 *         description: Cannot remove default account or only remaining account
 *       404:
 *         description: Wallet or bank account not found
 *       401:
 *         description: Unauthorized
 */
router.delete("/wallet/bank-account/:accountId", authMiddleware, deleteBankAccount);

/**
 * @swagger
 * /api/wallet/pin:
 *   post:
 *     tags: [Wallet]
 *     summary: Create a withdrawal PIN
 *     description: >
 *       Sets a 4–6 digit numeric PIN required to authorise withdrawals.
 *       Can only be called once — use PUT /api/wallet/pin to change an existing PIN.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WithdrawalPin'
 *     responses:
 *       201:
 *         description: Withdrawal PIN created successfully
 *       400:
 *         description: PIN already exists or invalid format
 *       401:
 *         description: Unauthorized
 *   put:
 *     tags: [Wallet]
 *     summary: Change withdrawal PIN
 *     description: Changes an existing withdrawal PIN. Requires the current PIN for verification.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - currentPin
 *               - newPin
 *             properties:
 *               currentPin:
 *                 type: string
 *                 description: Current 4–6 digit PIN
 *               newPin:
 *                 type: string
 *                 description: New 4–6 digit PIN
 *     responses:
 *       200:
 *         description: PIN changed successfully
 *       400:
 *         description: No PIN set, invalid format, or new PIN same as current
 *       401:
 *         description: Incorrect current PIN or unauthorized
 *       429:
 *         description: Too many failed attempts — account locked temporarily
 */
router.post("/wallet/pin", authMiddleware, createWithdrawalPin);
router.put("/wallet/pin", authMiddleware, changeWithdrawalPin);

/**
 * @swagger
 * /api/wallet/pin/forgot:
 *   post:
 *     tags: [Wallet]
 *     summary: "Reset PIN — Step 1: request a reset code"
 *     description: >
 *       Starts the withdrawal PIN reset flow for a user who has forgotten their PIN.
 *       Generates a 6-digit OTP, stores a hashed copy (15-minute validity) and emails
 *       the code to the account's registered email. The code is never returned in the
 *       response. Requires that a withdrawal PIN already exists.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Reset code sent to the registered email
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
 *                   example: "A withdrawal PIN reset code has been sent to your email."
 *                 expiresIn:
 *                   type: string
 *                   example: "15 minutes"
 *       400:
 *         description: No withdrawal PIN set
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Wallet not found
 */
router.post("/wallet/pin/forgot", authMiddleware, forgotWithdrawalPin);

/**
 * @swagger
 * /api/wallet/pin/verify-reset:
 *   post:
 *     tags: [Wallet]
 *     summary: "Reset PIN — Step 2: verify the reset code"
 *     description: >
 *       Verifies the 6-digit OTP emailed in step 1. On success the OTP is consumed
 *       (cannot be replayed) and a one-time `resetSession` nonce is returned. Store
 *       this value — it is required as proof-of-possession in step 3
 *       (PUT /api/wallet/pin/reset). After 5 incorrect attempts the code is
 *       invalidated and a new one must be requested.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - code
 *             properties:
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
 *                   example: "Code verified. You may now set a new withdrawal PIN."
 *                 resetSession:
 *                   type: string
 *                   description: One-time proof-of-possession token for step 3
 *                   example: "a3f1c8e2b9d4..."
 *       400:
 *         description: Invalid format, no active reset request, or expired/incorrect code
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Wallet not found
 *       429:
 *         description: Too many incorrect attempts — request a new code
 */
router.post("/wallet/pin/verify-reset", authMiddleware, verifyWithdrawalPinReset);

/**
 * @swagger
 * /api/wallet/pin/reset:
 *   put:
 *     tags: [Wallet]
 *     summary: "Reset PIN — Step 3: set a new PIN"
 *     description: >
 *       Sets a new withdrawal PIN. Requires the `resetSession` token returned by
 *       step 2 (POST /api/wallet/pin/verify-reset) as proof that the caller verified
 *       the OTP. The reset state is consumed and any active PIN lockout is cleared.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - newPin
 *               - resetSession
 *             properties:
 *               newPin:
 *                 type: string
 *                 pattern: '^\d{4,6}$'
 *                 description: The new 4–6 digit PIN
 *                 example: "1234"
 *               resetSession:
 *                 type: string
 *                 description: The one-time token returned by step 2
 *                 example: "a3f1c8e2b9d4..."
 *     responses:
 *       200:
 *         description: Withdrawal PIN reset successfully
 *       400:
 *         description: Invalid PIN format, or invalid/expired reset session
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: Wallet not found
 */
router.put("/wallet/pin/reset", authMiddleware, resetWithdrawalPin);

/**
 * @swagger
 * /api/wallet/withdraw:
 *   post:
 *     tags: [Wallet]
 *     summary: Request withdrawal from wallet to default bank account
 *     description: >
 *       Initiates a withdrawal to the default bank account. Requires a valid
 *       withdrawal PIN. A 1% fee (min ₦100) is applied.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - amount
 *               - pin
 *             properties:
 *               amount:
 *                 type: number
 *                 minimum: 1
 *                 description: Withdrawal amount in NGN
 *               pin:
 *                 type: string
 *                 description: 4–6 digit withdrawal PIN
 *     responses:
 *       200:
 *         description: Withdrawal request submitted successfully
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
 *                     transactionId:
 *                       type: string
 *                     amount:
 *                       type: number
 *                     fee:
 *                       type: number
 *                     totalDeduction:
 *                       type: number
 *                     remainingBalance:
 *                       type: number
 *                     estimatedProcessingTime:
 *                       type: string
 *       400:
 *         description: Invalid withdrawal request
 *       401:
 *         description: Unauthorized
 */
router.post("/wallet/withdraw", authMiddleware, requestWithdrawal);

/**
 * @swagger
 * /api/wallet/withdrawals:
 *   get:
 *     tags: [Wallet]
 *     summary: Get user's withdrawal history
 *     description: |
 *       Bank withdrawals only (bill payments are not listed). A withdrawal stays
 *       `pending` until its payout is confirmed; `payout.status` says whether it
 *       is awaiting approval (absent / `rejected`) or in transit.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *         description: Number of items per page
 *     responses:
 *       200:
 *         description: Withdrawal history retrieved successfully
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
 *                     withdrawals:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/WithdrawalHistoryItem'
 *                     pagination:
 *                       type: object
 *                       properties:
 *                         currentPage:
 *                           type: integer
 *                         totalTransactions:
 *                           type: integer
 *                         hasMore:
 *                           type: boolean
 *       401:
 *         description: Unauthorized
 */
router.get("/wallet/withdrawals", authMiddleware, getWithdrawalHistory);

/**
 * @swagger
 * /api/wallet/stats:
 *   get:
 *     tags: [Wallet]
 *     summary: Get wallet statistics and analytics
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Wallet statistics retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   $ref: '#/components/schemas/WalletStats'
 *       404:
 *         description: Wallet not found
 *       401:
 *         description: Unauthorized
 */
router.get("/wallet/stats", authMiddleware, getWalletStats);

/**
 * @swagger
 * /api/wallet/earnings-overview:
 *   get:
 *     tags: [Wallet]
 *     summary: Get user earnings overview (today, week, total, pending)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Earnings overview retrieved successfully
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
 *                     today:
 *                       type: number
 *                       description: Earnings credited since midnight (Africa/Lagos)
 *                     thisWeek:
 *                       type: number
 *                       description: Earnings credited since the start of the week
 *                     total:
 *                       type: number
 *                       description: Lifetime earnings
 *                     pending:
 *                       type: number
 *                       description: |
 *                         Withdrawals requested or in transit, as the amount the bank
 *                         will receive (fees excluded; bill payments are not counted)
 *                     currentBalance:
 *                       type: number
 *       404:
 *         description: Wallet not found
 */
router.get("/wallet/earnings-overview", authMiddleware, getEarningsOverview);

// Transaction Routes

/**
 * @swagger
 * /api/transactions:
 *   get:
 *     tags: [Transactions]
 *     summary: Get transaction history for the authenticated user
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *         description: Number of items per page
 *       - in: query
 *         name: type
 *         schema:
 *           type: string
 *           enum: [order_payment, order_refund, platform_commission, vendor_commission, dispatch_commission, vat_collection, vat_remittance, wallet_deposit, wallet_withdrawal, wallet_transfer, payment_processing_fee, bank_transfer_fee, system_adjustment, reconciliation]
 *         description: Filter by transaction type
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Start date for filtering
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *         description: End date for filtering
 *     responses:
 *       200:
 *         description: Transaction history retrieved successfully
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
 *                     transactions:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/Transaction'
 *                     pagination:
 *                       type: object
 *                       properties:
 *                         currentPage:
 *                           type: integer
 *                         totalTransactions:
 *                           type: integer
 *                         hasMore:
 *                           type: boolean
 *       401:
 *         description: Unauthorized
 */
router.get("/transactions", authMiddleware, getTransactionHistory);

/**
 * @swagger
 * /api/transactions/vat-summary:
 *   get:
 *     tags: [Transactions]
 *     summary: Get VAT summary for admin users
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Start date for VAT summary
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *         description: End date for VAT summary
 *     responses:
 *       200:
 *         description: VAT summary retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   $ref: '#/components/schemas/VATSummary'
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin access required
 */
router.get("/transactions/vat-summary", authMiddleware, isAdmin, can("finance.read"), getVATSummary);

/**
 * @swagger
 * /api/transactions/{transactionId}/reverse:
 *   post:
 *     tags: [Transactions]
 *     summary: Reverse a transaction (admin only)
 *     description: |
 *       Same rules as `POST /api/admin/transactions/{transactionId}/reverse`.
 *       Only internal bookings (`system_adjustment`, `reconciliation`) can be
 *       reversed; order payments, refunds and withdrawals return 409 with the
 *       flow to use instead.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *         description: Transaction ID to reverse
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - reason
 *             properties:
 *               reason:
 *                 type: string
 *                 description: Reason for reversal
 *     responses:
 *       200:
 *         description: Transaction reversed successfully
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
 *                   $ref: '#/components/schemas/Transaction'
 *       400:
 *         description: Missing or overlong reason
 *       404:
 *         description: Transaction not found
 *       409:
 *         description: Not a reversible type, not completed, or already reversed
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin access required
 */
router.post("/transactions/:transactionId/reverse", authMiddleware, isAdmin, can("finance.manage"), reverseTransaction);

// Admin Withdrawal Management Routes

/**
 * @swagger
 * /api/admin/withdrawals/pending:
 *   get:
 *     tags: [Transactions]
 *     summary: Get all pending withdrawal requests (admin only)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *         description: Page number
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *         description: Number of items per page
 *     responses:
 *       200:
 *         description: Pending withdrawals retrieved successfully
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
 *                     withdrawals:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           transactionId:
 *                             type: string
 *                           reference:
 *                             type: string
 *                           user:
 *                             type: object
 *                             properties:
 *                               _id:
 *                                 type: string
 *                               fullName:
 *                                 type: string
 *                               email:
 *                                 type: string
 *                               mobile:
 *                                 type: string
 *                           amount:
 *                             type: number
 *                           fee:
 *                             type: number
 *                           totalDeduction:
 *                             type: number
 *                           createdAt:
 *                             type: string
 *                             format: date
 *                           payout:
 *                             type: object
 *                             nullable: true
 *                             description: |
 *                               Set when an earlier approval's transfer was refused by the
 *                               provider (`status: rejected`, see `message`); nothing moved and
 *                               the withdrawal can be approved again or rejected. Withdrawals
 *                               whose payout is in transit are not listed.
 *                             properties:
 *                               status:
 *                                 type: string
 *                                 enum: [rejected]
 *                               provider:
 *                                 type: string
 *                               reference:
 *                                 type: string
 *                               message:
 *                                 type: string
 *                               attempts:
 *                                 type: integer
 *                     pagination:
 *                       type: object
 *                       properties:
 *                         currentPage:
 *                           type: integer
 *                         totalWithdrawals:
 *                           type: integer
 *                         hasMore:
 *                           type: boolean
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin access required
 */
// Moved to routes/adminRouter.js → GET /api/admin/withdrawals/pending

/**
 * @swagger
 * /api/admin/withdrawals/{transactionId}/process:
 *   post:
 *     tags: [Transactions]
 *     summary: Process withdrawal request (admin only)
 *     description: |
 *       `reject` returns amount + fee to the wallet. `approve` sends the transfer
 *       through the active payment provider. The withdrawal only becomes
 *       `completed` once the provider confirms the transfer — immediately (200)
 *       or later via its disbursement webhook / a 5-minute requery (202, status
 *       stays `pending` with `payoutStatus: in_transit`). A payout the provider
 *       later fails or reverses returns amount + fee to the wallet and alerts admins.
 *       If the provider refuses to start the transfer, nothing moves (502) and the
 *       withdrawal can be approved again (under a new reference) or rejected.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *         description: Transaction ID to process
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - action
 *             properties:
 *               action:
 *                 type: string
 *                 enum: [approve, reject]
 *                 description: Action to take on the withdrawal
 *               reason:
 *                 type: string
 *                 description: Reason for the action (required for reject)
 *     responses:
 *       200:
 *         description: Rejected and refunded, or approved and confirmed paid by the provider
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
 *                     transactionId:
 *                       type: string
 *                     amount:
 *                       type: number
 *                     status:
 *                       type: string
 *                       enum: [completed, pending, cancelled]
 *                       description: Ledger status — `pending` while an approved payout is in transit
 *                     payoutStatus:
 *                       type: string
 *                       enum: [succeeded, in_transit]
 *                       description: Where the transfer stands (for approved withdrawals)
 *                     provider:
 *                       type: string
 *                       enum: [monnify, flutterwave]
 *                       description: Payment provider that sent the payout (for approved withdrawals)
 *                     providerReference:
 *                       type: string
 *                       description: Payout reference, `WD_<transactionId>` (`…_R<n>` on a retry) (for approved withdrawals)
 *                     providerStatus:
 *                       type: string
 *                       nullable: true
 *                       description: The provider's transfer status at approval, e.g. SUCCESS, PENDING or PENDING_AUTHORIZATION (for approved withdrawals)
 *                     refundAmount:
 *                       type: number
 *                       description: Refund amount (for rejected withdrawals)
 *                     reversalTransactionId:
 *                       type: string
 *                       description: Reversal transaction ID (for rejected withdrawals)
 *       202:
 *         description: Approved; the transfer is in transit (or the provider did not answer in time) and will be confirmed automatically. Same body as 200.
 *       400:
 *         description: Invalid action, or the wallet has no default bank account
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin access required
 *       404:
 *         description: Withdrawal not found or no longer pending
 *       409:
 *         description: The payout is already in transit, or another request is processing it
 *       502:
 *         description: The provider refused to start the transfer; nothing moved
 */
// Moved to routes/adminRouter.js → POST /api/admin/withdrawals/:transactionId/process

/**
 * @swagger
 * /api/admin/withdrawals/stats:
 *   get:
 *     tags: [Transactions]
 *     summary: Get withdrawal statistics (admin only)
 *     description: |
 *       Bank withdrawals only (bill payments excluded). Each figure is split into
 *       `totalAmount` (what the banks receive), `totalFees` (kept by the platform)
 *       and `totalDeduction` (both — what left the wallets). `pending` includes
 *       withdrawals whose payout is still in transit.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *         description: Start date for statistics
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *         description: End date for statistics
 *     responses:
 *       200:
 *         description: Withdrawal statistics retrieved successfully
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
 *                     period:
 *                       type: object
 *                       properties:
 *                         startDate:
 *                           type: string
 *                           format: date
 *                         endDate:
 *                           type: string
 *                           format: date
 *                     statusBreakdown:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           _id:
 *                             type: string
 *                             enum: [pending, completed, cancelled, failed, reversed]
 *                           count:
 *                             type: number
 *                           totalAmount:
 *                             type: number
 *                             description: Paid (or to be paid) to bank accounts
 *                           totalFees:
 *                             type: number
 *                           totalDeduction:
 *                             type: number
 *                             description: totalAmount + totalFees
 *                     totals:
 *                       type: object
 *                       properties:
 *                         totalCount:
 *                           type: number
 *                         totalAmount:
 *                           type: number
 *                           description: Paid (or to be paid) to bank accounts
 *                         totalFees:
 *                           type: number
 *                         totalDeduction:
 *                           type: number
 *                           description: totalAmount + totalFees
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Admin access required
 */
// Moved to routes/adminRouter.js → GET /api/admin/withdrawals/stats

// Wallet Receipt Routes

/**
 * @swagger
 * /api/wallet/withdrawal-receipt/{transactionId}:
 *   get:
 *     summary: Generate withdrawal receipt PDF
 *     description: Generate and download PDF receipt for a completed withdrawal
 *     tags: [Wallet, Receipts]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *         description: Transaction ID for which to generate receipt
 *     responses:
 *       200:
 *         description: PDF withdrawal receipt generated and downloaded successfully
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *             example: "PDF file content"
 *       400:
 *         description: Withdrawal not completed or invalid request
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
 *                   example: "Receipt can only be generated for completed withdrawals"
 *       403:
 *         description: Access denied - withdrawal doesn't belong to user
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
 *                   example: "Access denied. This withdrawal doesn't belong to you."
 *       404:
 *         description: Withdrawal transaction not found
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
 *                   example: "Withdrawal transaction not found"
 *       500:
 *         description: Failed to generate or download receipt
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
 *                   example: "Failed to download withdrawal receipt"
 */
router.get("/wallet/withdrawal-receipt/:transactionId", authMiddleware, async (req, res) => {
  const { transactionId } = req.params;
  const { _id } = req.user;
  
  try {
    // Get withdrawal transaction
    const transaction = await Transaction.findOne({
      ...WITHDRAWAL,
      transactionId,
      "entries.userId": _id
    });
    
    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: "Withdrawal transaction not found"
      });
    }
    
    if (transaction.status !== 'completed') {
      return res.status(400).json({
        success: false,
        message: "Receipt can only be generated for completed withdrawals"
      });
    }
    
    // Get user and wallet data
    const user = await User.findById(_id);
    const wallet = await Wallet.findOne({ user: _id });
    
    if (!user || !wallet) {
      return res.status(404).json({
        success: false,
        message: "User or wallet not found"
      });
    }
    
    // Generate withdrawal receipt data
    const receiptData = {
      receiptNumber: transaction.transactionId,
      date: transaction.createdAt.toLocaleDateString('en-NG'),
      time: transaction.createdAt.toLocaleTimeString('en-NG'),
      
      // User information
      user: {
        name: user.fullName || 'User',
        email: user.email,
        phone: user.mobile || 'N/A'
      },
      
      // Withdrawal details
      withdrawal: {
        ...amountsOf(transaction),
        bankAccount: wallet.defaultBankAccount,
        status: transaction.status,
        processedAt: transaction.audit.approvedAt || transaction.createdAt
      },
      
      // Company information
      company: {
        name: 'WigoMarket',
        address: 'Lagos, Nigeria',
        phone: '+234 XXX XXX XXXX',
        email: 'support@wigomarket.com',
        website: 'www.wigomarket.com'
      }
    };
    
    // Generate PDF receipt
    const pdfPath = await receiptService.generateWithdrawalReceipt(receiptData);
    
    // Send PDF file
    res.download(pdfPath, `withdrawal_receipt_${transactionId}.pdf`, (err) => {
      if (err) {
        console.error('Error sending PDF:', err);
        res.status(500).json({
          success: false,
          message: "Failed to download withdrawal receipt"
        });
      }
    });
    
  } catch (error) {
    console.log(error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to generate withdrawal receipt"
    });
  }
});

module.exports = router;
