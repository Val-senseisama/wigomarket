/**
 * @file adminRouter.js
 * @description Admin-only endpoints for audit trail and application log querying.
 *
 * All routes require authentication + admin role.
 *
 * Audit logs  → stored in the AuditLog collection (90-day TTL)
 * App logs    → stored in the app_logs collection by Winston MongoDB transport (30-day TTL)
 *               Only available when MONGO_URL is set and winston-mongodb is installed.
 */

const express = require("express");
const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const AuditLog = require("../models/auditLogModel");
const { containsFilter } = require("../utils/searchRegex");
const { parseDateBound } = require("../utils/dateRange");
const { authMiddleware, isAdmin, requirePermission: can } = require("../middleware/authMiddleware");
const admin = require("../controllers/admin");
const refunds = require("../controllers/refund/admin");
const support = require("../controllers/support");
const {
  getPendingWithdrawals,
  processWithdrawal,
  getWithdrawalStats,
} = require("../controllers/withdrawalController");

const router = express.Router();

// All routes in this file require admin access.
// isAdmin also enforces that the caller's activeRole === "admin" (and, in
// production, two-factor sign-in). Each route then needs one permission of
// the caller's adminRole — utils/adminPermissions.
router.use(authMiddleware, isAdmin);

// ── Dashboard ───────────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/overview:
 *   get:
 *     summary: Aggregated platform counts for the admin dashboard
 *     description: Totals for users, stores, orders, wallets and revenue.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Success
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
 *                     users:
 *                       type: object
 *                       properties:
 *                         byStatus:
 *                           type: array
 *                           items: { type: object, properties: { _id: { type: string }, count: { type: integer } } }
 *                         byRole:
 *                           type: array
 *                           items: { type: object, properties: { _id: { type: string }, count: { type: integer } } }
 *                     dispatchProfiles:
 *                       type: object
 *                       properties:
 *                         byStatus:
 *                           type: array
 *                           items: { type: object, properties: { _id: { type: string }, count: { type: integer } } }
 *                     stores:
 *                       type: object
 *                       properties:
 *                         byStatus:
 *                           type: array
 *                           items: { type: object, properties: { _id: { type: string }, count: { type: integer } } }
 *                     orders:
 *                       type: object
 *                       properties:
 *                         byStatus:
 *                           type: array
 *                           items: { type: object, properties: { _id: { type: string }, count: { type: integer } } }
 *                         today:
 *                           type: integer
 *                     withdrawals:
 *                       type: object
 *                       description: |
 *                         Unsettled bank withdrawals (bill payments excluded). Amounts are
 *                         what the bank accounts will receive, fees excluded.
 *                       properties:
 *                         pending:
 *                           type: integer
 *                           description: Awaiting an admin decision (GET /api/admin/withdrawals/pending)
 *                         pendingAmount:
 *                           type: number
 *                         inTransit:
 *                           type: integer
 *                           description: Approved; payout sent and awaiting the provider's confirmation
 *                         inTransitAmount:
 *                           type: number
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/overview", can("overview"), admin.getOverview);

// ── User management ───────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/users:
 *   get:
 *     summary: List users
 *     description: Paginated, filterable by role, status and free-text search.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: role
 *         schema: { type: string, enum: [buyer, seller, dispatch, admin] }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, inactive, suspended] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Matches name, email or phone
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/users", can("users.read"), admin.listUsers);
/**
 * @swagger
 * /api/admin/users/{id}:
 *   get:
 *     summary: Get a single user with related detail
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.get("/users/:id", can("users.read"), admin.getUserDetail);
/**
 * @swagger
 * /api/admin/users/{id}/roles:
 *   put:
 *     summary: Replace a user's roles (super admin)
 *     description: >
 *       Overwrites the user's role array and, for admins, their `adminRole`
 *       (super_admin, finance, support, moderator — see utils/adminPermissions).
 *       `adminRole` is required when granting admin to someone without one, and
 *       cleared when admin is removed. Removing admin or changing adminRole
 *       signs the user out everywhere. Needs the users.roles permission
 *       (super_admin). Audited as admin.user.roles_updated.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [roles]
 *             properties:
 *               roles:
 *                 type: array
 *                 items: { type: string, enum: [buyer, seller, dispatch, admin] }
 *               adminRole:
 *                 type: string
 *                 enum: [super_admin, finance, support, moderator]
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         description: >
 *           Empty or unknown roles, unknown adminRole, admin granted without an
 *           adminRole, a malformed id, or removing your own admin role or changing
 *           your own adminRole
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/users/:id/roles", can("users.roles"), admin.updateUserRoles);
/**
 * @swagger
 * /api/admin/users/{id}/status:
 *   put:
 *     summary: Activate, deactivate or suspend a user
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [active, inactive, suspended]
 *               reason:
 *                 type: string
 *                 description: Recorded in the audit trail
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         description: Unknown status, a malformed id, or changing your own account status
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin with users.manage, or the target is an admin and the caller isn't a super admin
 *       404:
 *         description: Not found
 */
router.put("/users/:id/status", can("users.manage"), admin.setUserStatus);

// ── Dispatch (rider) management ────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/dispatch-profiles:
 *   get:
 *     summary: List dispatch rider profiles
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [pending, approved, rejected, suspended] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Rider name, email or phone, or vehicle plate number (contains, case-insensitive)
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/dispatch-profiles", can("dispatch.read"), admin.listDispatchProfiles);

/**
 * @swagger
 * /api/admin/dispatch-profiles/{id}:
 *   get:
 *     summary: Get one dispatch profile
 *     description: |
 *       The rider's profile with documents, payout account, vehicle, rating,
 *       earnings and `setupLevel`, plus the owning user (name, email, phone,
 *       status). Read straight from the database, not the profile cache.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The profile
 *       400:
 *         description: Malformed id
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.get("/dispatch-profiles/:id", can("dispatch.read"), admin.getDispatchProfile);
/**
 * @swagger
 * /api/admin/dispatch-profiles/{id}/approve:
 *   put:
 *     summary: Approve a dispatch profile
 *     description: Allows the rider to begin accepting deliveries.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/dispatch-profiles/:id/approve", can("dispatch.manage"), admin.approveDispatchProfile);
/**
 * @swagger
 * /api/admin/dispatch-profiles/{id}/reject:
 *   put:
 *     summary: Reject a dispatch profile
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *                 description: Shown to the rider and audited
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/dispatch-profiles/:id/reject", can("dispatch.manage"), admin.rejectDispatchProfile);
/**
 * @swagger
 * /api/admin/dispatch-profiles/{id}/suspend:
 *   put:
 *     summary: Suspend an approved dispatch profile
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/dispatch-profiles/:id/suspend", can("dispatch.manage"), admin.suspendDispatchProfile);
/**
 * @swagger
 * /api/admin/dispatch-profiles/{id}/documents/{docType}/verify:
 *   put:
 *     summary: Mark a rider's uploaded document verified or unverified
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: docType
 *         required: true
 *         schema: { type: string }
 *         description: Which uploaded document to act on
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               verified:
 *                 type: boolean
 *                 default: true
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put(
  "/dispatch-profiles/:id/documents/:docType/verify",
  can("dispatch.manage"), admin.verifyDispatchDocument,
);

// ── Store management ──────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/stores:
 *   get:
 *     summary: List stores
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/stores", can("stores.read"), admin.listStores);

/**
 * @swagger
 * /api/admin/stores/{id}:
 *   get:
 *     summary: Get one store with product and order counts
 *     description: |
 *       The store document (including KYC fields such as `ownerNIN`) with its
 *       owner, product counts by status (`active` / `hidden`) and order counts
 *       by canonical status. List the orders with
 *       `GET /api/admin/orders?store={id}`.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Store detail
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     store: { type: object }
 *                     products:
 *                       type: object
 *                       properties:
 *                         total: { type: integer }
 *                         byStatus: { type: array, items: { type: object, properties: { _id: { type: string }, count: { type: integer } } } }
 *                     orders:
 *                       type: object
 *                       properties:
 *                         total: { type: integer }
 *                         byStatus: { type: array, items: { type: object, properties: { _id: { type: string }, count: { type: integer } } } }
 *       400:
 *         description: Malformed id
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.get("/stores/:id", can("stores.read"), admin.getStoreDetail);
/**
 * @swagger
 * /api/admin/stores/{id}/status:
 *   put:
 *     summary: Change a store's status
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/stores/:id/status", can("stores.manage"), admin.setStoreStatus);

// ── Order management ──────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/orders:
 *   get:
 *     summary: List all orders across stores (paginated, filterable)
 *     description: |
 *       Platform-wide order list for the admin dashboard. Same query contract
 *       and response shape as `GET /api/store/orders`: category
 *       (all/pending/ongoing/history, `recent` = all), multi-value status,
 *       orderType, dateFrom, dateTo (a bare date such as 2026-10-01 covers that
 *       whole Africa/Lagos day), search (order number or customer name),
 *       sortBy, sortOrder, page, limit.
 *
 *       Admin-only scoping: `store` limits the list to orders containing that
 *       store's items, `buyer` to orders placed by that user. The category
 *       `counts` are scoped the same way.
 *
 *       Each row's `allowedActions` reflects admin override power, so it can
 *       include transitions a seller or rider could not perform.
 *
 *       Unlike the seller list, rows show the **whole order** (`itemsCount`,
 *       `amount` incl. delivery) and include unpaid card/bank checkouts.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: store
 *         schema: { type: string }
 *         description: Store id; only orders containing this store's items
 *       - in: query
 *         name: buyer
 *         schema: { type: string }
 *         description: User id; only orders placed by this buyer
 *     responses:
 *       200:
 *         description: Paginated list of order rows with category counts
 *       400:
 *         description: Unknown `category` or `status` value, unparseable `dateFrom`/`dateTo`, `dateFrom` after `dateTo`, or a malformed `store`/`buyer` id
 */
router.get("/orders", can("orders.read"), admin.listOrders);

/**
 * @swagger
 * /api/admin/orders/{id}:
 *   get:
 *     summary: Get full order detail (any order)
 *     description: |
 *       Full order detail for the admin order-details screen: header, buyer &
 *       delivery info, line items, totals, payment info, lifecycle timeline, and
 *       buyer note.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Order detail
 *       404:
 *         description: Order not found
 */
router.get("/orders/:id", can("orders.read"), admin.getOrderDetail);

/**
 * @swagger
 * /api/admin/orders/{id}/contact:
 *   post:
 *     summary: Send a direct message to the buyer of an order
 *     description: |
 *       Sends a free-text message to the customer who placed the order. The
 *       message is stored as an in-app notification and delivered over the
 *       buyer's enabled channels (push + email).
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message:
 *                 type: string
 *                 maxLength: 2000
 *                 example: "Hi, your order is being prepared and will ship today."
 *     responses:
 *       200:
 *         description: Message sent
 *       400:
 *         description: Missing or invalid message
 *       404:
 *         description: Order not found
 */
router.post("/orders/:id/contact", can("orders.manage"), admin.contactCustomer);

// ── Wallet management ─────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/wallets:
 *   get:
 *     summary: List wallets, highest balance first
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, suspended, frozen, closed] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Owner name, email or phone (contains, case-insensitive)
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/wallets", can("finance.read"), admin.listWallets);
/**
 * @swagger
 * /api/admin/wallets/{id}/status:
 *   put:
 *     summary: Freeze, close or reactivate a wallet
 *     description: A non-active wallet rejects all debits and credits.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [active, frozen, closed]
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/wallets/:id/status", can("finance.manage"), admin.setWalletStatus);
/**
 * @swagger
 * /api/admin/wallets/{id}/limits:
 *   put:
 *     summary: Update a wallet's withdrawal limits
 *     description: Amounts are in NGN. Enforced atomically on every withdrawal.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               dailyWithdrawal:
 *                 type: number
 *               monthlyWithdrawal:
 *                 type: number
 *               minimumBalance:
 *                 type: number
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.put("/wallets/:id/limits", can("finance.manage"), admin.updateWalletLimits);

// ── Withdrawals (handlers shared with the wallet flow) ─────────────────────────

/**
 * @swagger
 * /api/admin/transactions:
 *   get:
 *     summary: Browse the ledger
 *     description: |
 *       Read-only, newest-first list of double-entry ledger transactions with
 *       their entries (entry `userId` populated with name and email). Amounts
 *       are returned exactly as stored. `data.filters` lists the valid
 *       `type`, `status` and `account` values.
 *
 *       Given both `account` and `userId`, only transactions with an entry
 *       matching **both** are returned (e.g. one seller's wallet).
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: type, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string } }
 *       - { in: query, name: account, schema: { type: string }, description: "Entry account, e.g. wallet_vendor" }
 *       - { in: query, name: userId, schema: { type: string }, description: User on any entry }
 *       - { in: query, name: orderId, schema: { type: string }, description: Transactions related to this order }
 *       - { in: query, name: search, schema: { type: string }, description: Prefix of transactionId or reference }
 *       - { in: query, name: dateFrom, schema: { type: string }, description: "ISO date; a bare date covers the whole Africa/Lagos day" }
 *       - { in: query, name: dateTo, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, default: 1, minimum: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 25, minimum: 1, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ transactions, pagination, filters }`"
 *       400:
 *         description: Unknown type/status/account, malformed id, or bad date range
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/transactions", can("finance.read"), admin.listTransactions);

/**
 * @swagger
 * /api/admin/transactions/{transactionId}:
 *   get:
 *     summary: Get one ledger transaction
 *     description: |
 *       The transaction (entries and audit users populated) plus `related`:
 *       transactions that offset it — reversals, refunds of a payment, or the
 *       wallet refund of a rejected withdrawal (matched on
 *       `metadata.originalTransactionId`).
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: "`{ transaction, related }`"
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Not found
 */
router.get("/transactions/:transactionId", can("finance.read"), admin.getTransaction);

// ── Finance operations ───────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/transactions/{transactionId}/reverse:
 *   post:
 *     summary: Reverse an internal ledger transaction
 *     description: |
 *       Books mirrored entries and moves the affected wallet balances, in one
 *       database transaction with its audit entry. Only `system_adjustment` and
 *       `reconciliation` transactions can be reversed: order payments, refunds and
 *       withdrawals also moved money outside the ledger, so they return 409 naming
 *       the flow to use instead.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: transactionId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200:
 *         description: "`{ original, reversal }`"
 *       400:
 *         description: Missing or overlong reason
 *       404:
 *         description: Not found
 *       409:
 *         description: Not a reversible type, not completed, or already reversed
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.post("/transactions/:transactionId/reverse", can("finance.manage"), admin.reverseTransaction);

/**
 * @swagger
 * /api/admin/wallets/{id}:
 *   get:
 *     summary: Get one wallet with bank accounts and reconciliation
 *     description: |
 *       The wallet (balance, limits, withdrawal stats, bank accounts with
 *       verification state) with its owner, what the ledger says the balance
 *       should be, any open drift record, and how many withdrawals are pending.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: "`{ wallet, reconciliation, pendingWithdrawals }`"
 *       400:
 *         description: Malformed id
 *       404:
 *         description: Not found
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/wallets/:id", can("finance.read"), admin.getWallet);

/**
 * @swagger
 * /api/admin/wallets/{id}/adjustments:
 *   post:
 *     summary: Manually credit or debit a wallet
 *     description: |
 *       Books a balanced `system_adjustment` (credit: Dr operating_expenses /
 *       Cr the user's wallet account; debit: Dr wallet / Cr platform_revenue) and
 *       moves the balance, with the audit entry, in one database transaction.
 *       Send a fresh `idempotencyKey` per adjustment: a repeat with the same key
 *       returns the first result (200, `replayed: true`) instead of moving money
 *       again. Debits can't take the balance below `limits.minimumBalance`.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [direction, amount, reason, idempotencyKey]
 *             properties:
 *               direction: { type: string, enum: [credit, debit] }
 *               amount: { type: number, description: "Naira; greater than 0, at most 2 decimal places" }
 *               reason: { type: string, maxLength: 500 }
 *               idempotencyKey: { type: string, description: "8-64 of A-Z a-z 0-9 - _" }
 *     responses:
 *       201:
 *         description: "Applied: `{ transaction, balance, replayed: false }`"
 *       200:
 *         description: "Already applied with this key: `{ transaction, balance, replayed: true }`"
 *       400:
 *         description: Invalid direction, amount, reason or key
 *       404:
 *         description: Wallet not found
 *       409:
 *         description: Wallet not active, or a debit larger than the available balance
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.post("/wallets/:id/adjustments", can("finance.manage"), admin.adjustWallet);

/**
 * @swagger
 * /api/admin/wallets/{id}/reconcile:
 *   post:
 *     summary: Reconcile one wallet against the ledger now
 *     description: |
 *       Runs the nightly wallet/ledger check for this wallet. Any difference opens
 *       (or updates) a drift record.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: "`{ walletBalance, ledgerBalance, driftKobo, openDrift }`"
 *       400:
 *         description: Malformed id
 *       404:
 *         description: Not found
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.post("/wallets/:id/reconcile", can("finance.manage"), admin.reconcileWallet);

/**
 * @swagger
 * /api/admin/wallet-drifts:
 *   get:
 *     summary: List wallet/ledger drift records
 *     description: |
 *       Found by the reconciliation. `drift` is wallet minus ledger, in naira.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [open, investigating, resolved, accepted] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ drifts, pagination, counts: { open, investigating } }`"
 *       400:
 *         description: Unknown status
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/wallet-drifts", can("finance.read"), admin.listWalletDrifts);

/**
 * @swagger
 * /api/admin/wallet-drifts/{id}:
 *   put:
 *     summary: Move a drift record through its lifecycle
 *     description: |
 *       `investigating`, or close it as `resolved` (fixed, e.g. with an adjustment)
 *       or `accepted` (understood, no change). Closing requires notes.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [investigating, resolved, accepted] }
 *               resolutionNotes: { type: string }
 *     responses:
 *       200:
 *         description: Updated
 *       400:
 *         description: Bad status or missing notes
 *       404:
 *         description: Not found
 *       409:
 *         description: Already closed
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.put("/wallet-drifts/:id", can("finance.manage"), admin.updateWalletDrift);

/**
 * @swagger
 * /api/admin/withdrawals:
 *   get:
 *     summary: Withdrawal history (all statuses)
 *     description: |
 *       Every real withdrawal (bill payments excluded), newest first, with the
 *       payout amount and fee. `status`: awaiting (needs a decision), in_transit,
 *       completed, cancelled (rejected), failed or reversed (both returned to the
 *       wallet). Pending rows include `destination`: the bank account an approval
 *       would pay, with its verification state.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [awaiting, in_transit, completed, cancelled, failed, reversed] } }
 *       - { in: query, name: search, schema: { type: string }, description: "Owner name, email or phone" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ withdrawals, pagination, counts: { awaiting, inTransit } }`"
 *       400:
 *         description: Unknown status
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/withdrawals", can("finance.read"), admin.listWithdrawals);

/**
 * @swagger
 * /api/admin/withdrawals/{transactionId}/recheck:
 *   post:
 *     summary: Ask the provider about an in-transit payout now
 *     description: |
 *       What the payout cron does every 5 minutes, on demand. A confirmed transfer
 *       completes the withdrawal; a failed or reversed one returns the money to
 *       the wallet.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: transactionId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: "Current payout state"
 *       404:
 *         description: Not found
 *       409:
 *         description: Not in transit
 *       502:
 *         description: Provider unreachable
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.post("/withdrawals/:transactionId/recheck", can("finance.manage"), admin.recheckWithdrawal);

/**
 * @swagger
 * /api/admin/bill-payments:
 *   get:
 *     summary: List bill payments (airtime, data, power, TV)
 *     description: |
 *       PINs, meter tokens and raw provider responses are left out.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, completed, failed, refunded] } }
 *       - { in: query, name: serviceType, schema: { type: string } }
 *       - { in: query, name: search, schema: { type: string }, description: "Buyer name, email or phone" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ payments, pagination, filters }`"
 *       400:
 *         description: Unknown status or serviceType
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/bill-payments", can("finance.read"), admin.listBillPayments);

// ── Verification ─────────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/verifications:
 *   get:
 *     summary: Verification queue counts
 *     description: |
 *       Accounts awaiting email verification, stores awaiting approval, riders
 *       ready for review (all documents and payout details in) or still
 *       incomplete, riders with unverified documents, unverified payout bank
 *       accounts, and withdrawals awaiting a decision whose payout account isn't
 *       verified.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Counts by area
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/verifications", can("verifications.read"), admin.getVerificationSummary);

/**
 * @swagger
 * /api/admin/bank-accounts:
 *   get:
 *     summary: List payout bank accounts across wallets
 *     description: |
 *       Unverified accounts on wallets with the most money first. `nameCheck`
 *       compares the account name the owner typed with their profile name.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: verified, schema: { type: boolean } }
 *       - { in: query, name: search, schema: { type: string }, description: "Owner, account number or account name" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ accounts, pagination }`"
 *       400:
 *         description: Bad verified value
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/bank-accounts", can("finance.read"), admin.listBankAccounts);

/**
 * @swagger
 * /api/admin/wallets/{id}/bank-accounts/{accountId}/resolve:
 *   post:
 *     summary: Check a payout account with the bank
 *     description: |
 *       Asks the payment provider who holds the account and records the answer.
 *       Returns how it compares with the stored account name and the owner's name
 *       (`match` / `partial` / `mismatch`). Required before verifying.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: accountId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: "`{ resolvedName, storedName, ownerName, matchesStoredName, matchesOwner }`"
 *       400:
 *         description: Malformed id, or no bank code to look up
 *       404:
 *         description: Not found
 *       409:
 *         description: The account's number or bank code changed during the lookup
 *       502:
 *         description: Provider lookup failed
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.post("/wallets/:id/bank-accounts/:accountId/resolve", can("finance.manage"), admin.resolveBankAccount);

/**
 * @swagger
 * /api/admin/wallets/{id}/bank-accounts/{accountId}/verification:
 *   put:
 *     summary: Mark a payout account verified or unverified
 *     description: |
 *       Verifying needs a provider lookup from the last 30 minutes (…/resolve) and
 *       records the bank's account name. Editing the account later clears it.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: accountId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [verified]
 *             properties:
 *               verified: { type: boolean }
 *               note: { type: string }
 *     responses:
 *       200:
 *         description: "Updated account"
 *       400:
 *         description: Malformed id or body
 *       404:
 *         description: Not found
 *       409:
 *         description: No lookup from the last 30 minutes for the current number and bank code, or the account changed meanwhile
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.put("/wallets/:id/bank-accounts/:accountId/verification", can("finance.manage"), admin.setBankAccountVerification);

// ── Moderation ───────────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/products:
 *   get:
 *     summary: List every product (any status, any shop)
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: "Title, SKU or brand" }
 *       - { in: query, name: store, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [active, hidden] } }
 *       - { in: query, name: moderated, schema: { type: boolean }, description: "Only (or no) admin takedowns" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ products, pagination, counts: { moderated } }`"
 *       400:
 *         description: Bad filter
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/products", can("catalog.manage"), admin.listProducts);

/**
 * @swagger
 * /api/admin/products/{id}/moderation:
 *   put:
 *     summary: Take a product down or restore it
 *     description: |
 *       A takedown sets the product to `hidden` (off every listing and checkout)
 *       and locks it: the seller's update and bulk-unhide refuse to change it.
 *       Restoring puts back the status it had before.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [hidden]
 *             properties:
 *               hidden: { type: boolean }
 *               reason: { type: string, description: Required when taking down }
 *     responses:
 *       200:
 *         description: Updated
 *       400:
 *         description: Bad body or missing reason
 *       404:
 *         description: Not found
 *       409:
 *         description: Already in that state
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.put("/products/:id/moderation", can("catalog.manage"), admin.setProductModeration);

/**
 * @swagger
 * /api/admin/reviews/{kind}:
 *   get:
 *     summary: List product reviews, seller reviews or rider ratings
 *     description: |
 *       `kind` is `product`, `store` (seller reviews) or `rider`. Rider ratings include buyer reports.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: kind, required: true, schema: { type: string, enum: [product, store, rider] } }
 *       - { in: query, name: status, schema: { type: string, enum: [active, hidden, reported] } }
 *       - { in: query, name: search, schema: { type: string }, description: "Review text" }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: "`{ reviews, pagination, counts: { reported } }`"
 *       400:
 *         description: Bad status
 *       404:
 *         description: Unknown kind
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/reviews/:kind", can("catalog.manage"), admin.listReviews);

/**
 * @swagger
 * /api/admin/reviews/{kind}/{id}/status:
 *   put:
 *     summary: Hide or restore a review
 *     description: |
 *       Hidden reviews drop out of the product's, shop's or rider's average.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - { in: path, name: kind, required: true, schema: { type: string, enum: [product, store, rider] } }
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [active, hidden] }
 *               reason: { type: string }
 *     responses:
 *       200:
 *         description: Updated
 *       400:
 *         description: Bad status or id
 *       404:
 *         description: Not found
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.put("/reviews/:kind/:id/status", can("catalog.manage"), admin.setReviewStatus);

/**
 * @swagger
 * /api/admin/categories:
 *   get:
 *     summary: Categories with product and subcategory counts
 *     description: |
 *       Create, update and delete through `/api/product/create-category`,
 *       `/update-category` and `DELETE /api/product/category`.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Categories with `productCount` and `childCount`
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/categories", can("catalog.manage"), admin.listCategories);

router.get("/withdrawals/pending", can("finance.read"), getPendingWithdrawals);
router.post("/withdrawals/:transactionId/process", can("finance.manage"), processWithdrawal);
router.get("/withdrawals/stats", can("finance.read"), getWithdrawalStats);

// ── Support requests ────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/support-requests:
 *   get:
 *     summary: List support requests
 *     description: >
 *       Every "Contact support" submission, newest first, with the sender's
 *       contact details. `counts` gives the open and in-progress queue sizes.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [open, in_progress, resolved] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Partial match on reference, email, first or last name
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, minimum: 1, maximum: 100 }
 *     responses:
 *       200:
 *         description: >
 *           `{ success, data: { requests, pagination, counts: { open, inProgress } } }`.
 *           Each request has reference, firstName, lastName, email, phone,
 *           message, user (populated, null for guests), status, response,
 *           respondedAt, respondedBy (populated), resolvedAt, createdAt, updatedAt.
 *       400:
 *         description: Invalid status
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/support-requests", can("support.read"), support.listSupportRequests);

/**
 * @swagger
 * /api/admin/support-requests/{reference}:
 *   put:
 *     summary: Reply to a support request and/or change its status
 *     description: |
 *       Send `response`, `status`, or both.
 *
 *       A `response` is saved on the request (a later one replaces it),
 *       shown to the user by `GET /api/support/requests/{reference}`, and
 *       emailed to the address on the request. Replying to an `open` request
 *       without a `status` moves it to `in_progress`.
 *
 *       Setting `resolved` stamps `resolvedAt`; moving it back clears it.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: reference
 *         required: true
 *         schema: { type: string, example: SR-7K2Q9XHD }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             minProperties: 1
 *             properties:
 *               response:
 *                 type: string
 *                 maxLength: 2000
 *                 example: We've refunded the duplicate charge. It should reach your card in 3–5 working days.
 *               status:
 *                 type: string
 *                 enum: [open, in_progress, resolved]
 *                 example: resolved
 *     responses:
 *       200:
 *         description: Updated; `data` is the full support request
 *       400:
 *         description: Nothing sent, invalid status, or response empty/over 2000 characters
 *       404:
 *         description: Support request not found
 */
router.put("/support-requests/:reference", can("support.manage"), support.updateSupportRequest);

// ── Refund requests ─────────────────────────────────────────────────────────

/**
 * @swagger
 * /api/admin/refund-requests:
 *   get:
 *     summary: Refund requests across all stores
 *     description: |
 *       Three queues need an admin, and `counts` gives their sizes for badges:
 *
 *       | `status` | What to do |
 *       |----------|------------|
 *       | `escalated` | The buyer escalated a rejected or ignored request. Approve or decline (`/decision`) — final. |
 *       | `needs_review` | A payout's outcome is unknown (e.g. Flutterwave timed out, or Monnify had not finalised it after 24h). Check the provider's dashboard, then `/resolve` with `refunded` or `not_refunded`. Never retried automatically, to avoid refunding twice. |
 *       | `failed` | The payment provider rejected the payout; no money moved. `/resolve` with `retry`. |
 *
 *       Admin rows include payout internals: `provider` (who took the charge
 *       and pays the refund), `providerRefundReference` (our reference for
 *       the current attempt — search the provider's dashboard by it),
 *       `providerRefundId`, `providerStatus`, `lastError`,
 *       `attempts`, `shortfalls` (seller already withdrew; `outstanding` is owed
 *       by them) and the full `history`.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *         description: One or more comma-separated raw statuses, e.g. `escalated,needs_review,failed`
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, maximum: 100 }
 *     responses:
 *       200:
 *         description: Refund requests
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refunds:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/RefundRequest'
 *                     pagination:
 *                       $ref: '#/components/schemas/RefundPagination'
 *                     counts:
 *                       type: object
 *                       properties:
 *                         escalated: { type: integer }
 *                         needsReview: { type: integer }
 *                         failed: { type: integer }
 *       400:
 *         description: Invalid status
 */
router.get("/refund-requests", can("refunds.read"), refunds.listRefundRequests);

/**
 * @swagger
 * /api/admin/refund-requests/{id}:
 *   get:
 *     summary: One refund request, with payout internals
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The refund request
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       404:
 *         description: Not found
 */
router.get("/refund-requests/:id", can("refunds.read"), refunds.getRefundRequest);

/**
 * @swagger
 * /api/admin/refund-requests/{id}/decision:
 *   post:
 *     summary: Decide an escalated refund request (final)
 *     description: |
 *       `approve` sends the refund to the buyer's card and takes the seller's
 *       share out of their wallet, exactly as a seller approval would.
 *       `decline` closes the request. Only `escalated` requests can be decided.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [decision]
 *             properties:
 *               decision: { type: string, enum: [approve, decline] }
 *               note: { type: string, description: Shown to the buyer }
 *     responses:
 *       200:
 *         description: Decided
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       400:
 *         description: Invalid decision
 *       404:
 *         description: Not found
 *       409:
 *         description: Not escalated
 */
router.post("/refund-requests/:id/decision", can("refunds.manage"), refunds.decideRefundRequest);

/**
 * @swagger
 * /api/admin/refund-requests/{id}/resolve:
 *   post:
 *     summary: Unstick a payout that could not complete on its own
 *     description: |
 *       - `needs_review` + `refunded`: the money did go out (confirmed on the
 *         provider's dashboard). Pass the provider's refund id unless the
 *         request already has one; the refund is then booked.
 *       - `needs_review` + `not_refunded`: no money moved; becomes `failed`.
 *       - `failed` + `retry`: send the refund to the payment provider again (under a new reference).
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [outcome]
 *             properties:
 *               outcome: { type: string, enum: [refunded, not_refunded, retry] }
 *               providerRefundId: { type: string, description: Required for `refunded` when the request has none yet }
 *               note: { type: string }
 *     responses:
 *       200:
 *         description: Resolved
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       400:
 *         description: Invalid outcome, or providerRefundId missing
 *       404:
 *         description: Not found
 *       409:
 *         description: Wrong state for that outcome, or the payment provider already confirmed the refund
 */
router.post("/refund-requests/:id/resolve", can("refunds.manage"), refunds.resolveRefundRequest);

// ── Audit logs ────────────────────────────────────────────────────────────────

// ── Helpers ───────────────────────────────────────────────────────────────────

function getAppLogsCollection() {
  return mongoose.connection.db.collection("app_logs");
}

// Level hierarchy: requesting 'warn' returns warn + error, etc.
/** Positive integer from a query value, clamped to [1, max]; `fallback` when absent or not a number. */
const intParam = (raw, fallback, max = Infinity) => {
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(1, n));
};

/**
 * `{ $gte, $lte }` for startDate/endDate, or `{ error }` for a bad value.
 * Bare YYYY-MM-DD dates cover the whole Lagos day (see utils/dateRange).
 */
const dateRangeParam = (startDate, endDate) => {
  const from = parseDateBound(startDate, "start");
  const to = parseDateBound(endDate, "end");
  if (from === false) return { error: "startDate must be an ISO date, e.g. 2026-10-01" };
  if (to === false) return { error: "endDate must be an ISO date, e.g. 2026-10-01" };
  if (from && to && from > to) return { error: "startDate must be on or before endDate" };
  const range = {};
  if (from) range.$gte = from;
  if (to) range.$lte = to;
  return { range: Object.keys(range).length ? range : null };
};

const LEVEL_SETS = {
  error: ["error"],
  warn:  ["error", "warn"],
  info:  ["error", "warn", "info"],
  http:  ["error", "warn", "info", "http"],
  debug: ["error", "warn", "info", "http", "debug"],
};

// ── Audit logs ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/audit-logs
 *
 * Query parameters (all optional):
 *   action       — partial match on action string, e.g. "payment"
 *   userId       — filter by actor user ID
 *   resourceType — order | product | store | user | wallet | payment | transaction | system | …
 *   resourceId   — filter by affected resource ID
 *   status       — success | failed
 *   requestId    — correlate with a specific HTTP request
 *   startDate    — ISO date string, inclusive
 *   endDate      — ISO date string, inclusive
 *   page         — page number (default 1)
 *   limit        — results per page (default 50, max 100)
 */
/**
 * @swagger
 * /api/admin/audit-logs:
 *   get:
 *     summary: Query the audit trail
 *     description: >
 *       Paginated, filterable audit log. Financial, security and admin actions
 *       are retained indefinitely; routine operational entries expire after 400
 *       days. Use requestId to correlate an entry with application logs.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: action
 *         schema: { type: string }
 *         description: Exact action name, e.g. wallet.deduct
 *       - in: query
 *         name: userId
 *         schema: { type: string }
 *         description: Filter by the actor who performed the action
 *       - in: query
 *         name: resourceType
 *         schema: { type: string, enum: [order, product, category, store, user, wallet, payment, transaction, dispatch, rating, wishlist, system] }
 *       - in: query
 *         name: resourceId
 *         schema: { type: string }
 *         description: An ObjectId resource, or a string reference such as a ledger transactionId
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [success, failed] }
 *       - in: query
 *         name: requestId
 *         schema: { type: string }
 *         description: Correlates with the x-request-id of the originating call
 *       - in: query
 *         name: startDate
 *         schema: { type: string }
 *         description: ISO date or date-time; a bare date starts at 00:00 Africa/Lagos
 *       - in: query
 *         name: endDate
 *         schema: { type: string }
 *         description: ISO date or date-time; a bare date ends at 23:59:59 Africa/Lagos
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         description: Malformed userId, or an invalid/inverted date range
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get(
  "/audit-logs",
  can("system.read"), asyncHandler(async (req, res) => {
    const {
      action,
      userId,
      resourceType,
      resourceId,
      status,
      requestId,
      startDate,
      endDate,
    } = req.query;

    if (userId !== undefined && !mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: "userId must be a valid id" });
    }
    const dates = dateRangeParam(startDate, endDate);
    if (dates.error) return res.status(400).json({ success: false, message: dates.error });

    const filter = {};
    const actionRx = containsFilter(action);
    if (actionRx) filter.action = actionRx;
    if (userId) filter["actor.userId"] = userId;
    if (typeof resourceType === "string" && resourceType) filter["resource.type"] = resourceType;
    // resourceId matches an ObjectId resource or a string ref (e.g. a ledger transactionId).
    if (typeof resourceId === "string" && resourceId) {
      filter.$or = mongoose.isValidObjectId(resourceId)
        ? [{ "resource.id": resourceId }, { "resource.ref": resourceId }]
        : [{ "resource.ref": resourceId }];
    }
    if (typeof status === "string" && status) filter.status = status;
    if (typeof requestId === "string" && requestId) filter.requestId = requestId;
    if (dates.range) filter.createdAt = dates.range;

    const pageNum = intParam(req.query.page, 1);
    const pageSize = intParam(req.query.limit, 50, 100);
    const skip = (pageNum - 1) * pageSize;

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        logs,
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / pageSize),
          hasMore: skip + logs.length < total,
        },
      },
    });
  }),
);

// Registered before /audit-logs/:id so "summary" isn't captured as an id.
/**
 * GET /api/admin/audit-logs/summary
 * Aggregated counts by action for the last 30 days — useful for dashboards.
 */
/**
 * @swagger
 * /api/admin/audit-logs/summary:
 *   get:
 *     summary: Aggregated audit counts for the last 30 days
 *     description: Counts grouped by action, status and resource type. Intended for dashboards.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get(
  "/audit-logs/summary",
  can("system.read"), asyncHandler(async (req, res) => {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [byAction, byStatus, byResource] = await Promise.all([
      AuditLog.aggregate([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: "$action", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 20 },
      ]),
      AuditLog.aggregate([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      AuditLog.aggregate([
        { $match: { createdAt: { $gte: since } } },
        { $group: { _id: "$resource.type", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
    ]);

    res.json({
      success: true,
      data: { period: "last_30_days", byAction, byStatus, byResource },
    });
  }),
);

/**
 * GET /api/admin/audit-logs/:id
 * Retrieve a single audit log entry.
 */
/**
 * @swagger
 * /api/admin/audit-logs/{id}:
 *   get:
 *     summary: Retrieve a single audit log entry
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Success
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       404:
 *         description: Log entry not found
 */
router.get(
  "/audit-logs/:id",
  can("system.read"), asyncHandler(async (req, res) => {
    const log = await AuditLog.findById(req.params.id).lean();
    if (!log) {
      return res.status(404).json({ success: false, message: "Log entry not found" });
    }
    res.json({ success: true, data: log });
  }),
);


// ── Application logs (Winston → MongoDB transport) ────────────────────────────

/**
 * GET /api/admin/app-logs
 *
 * Query parameters (all optional):
 *   level      — error | warn | info (returns that level AND above; default: error)
 *   requestId  — correlate with a specific HTTP request
 *   startDate  — ISO date string
 *   endDate    — ISO date string
 *   page, limit
 *
 * Returns 503 if the MongoDB log transport is not active.
 */
/**
 * @swagger
 * /api/admin/app-logs:
 *   get:
 *     summary: Query application logs
 *     description: >
 *       Reads the Winston MongoDB transport. Returns 503 when that transport is
 *       not active.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: level
 *         schema: { type: string, enum: [error, warn, info, http, debug], default: info }
 *       - in: query
 *         name: requestId
 *         schema: { type: string }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Free-text match against the log message
 *       - in: query
 *         name: startDate
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: endDate
 *         schema: { type: string, format: date-time }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 100, maximum: 100 }
 *     responses:
 *       200:
 *         description: Success
 *       400:
 *         description: Invalid or inverted startDate/endDate
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 *       503:
 *         description: MongoDB log transport is not active
 */
router.get(
  "/app-logs",
  can("system.read"), asyncHandler(async (req, res) => {
    const {
      level = "info",
      requestId,
      search,
      startDate,
      endDate,
    } = req.query;

    const dates = dateRangeParam(startDate, endDate);
    if (dates.error) return res.status(400).json({ success: false, message: dates.error });

    let collection;
    try {
      collection = getAppLogsCollection();
    } catch {
      return res.status(503).json({
        success: false,
        message: "App log collection unavailable. Ensure MONGO_URL is set and winston-mongodb is installed.",
      });
    }

    const levels = LEVEL_SETS[level] || [String(level)];
    const filter = { level: { $in: levels } };
    if (typeof requestId === "string" && requestId) filter["meta.requestId"] = requestId;
    const searchRx = containsFilter(search);
    if (searchRx) filter.message = searchRx;
    if (dates.range) filter.timestamp = dates.range;

    const pageNum = intParam(req.query.page, 1);
    const pageSize = intParam(req.query.limit, 100, 200);
    const skip = (pageNum - 1) * pageSize;

    const [logs, total] = await Promise.all([
      collection.find(filter).sort({ timestamp: -1 }).skip(skip).limit(pageSize).toArray(),
      collection.countDocuments(filter),
    ]);

    res.json({
      success: true,
      data: {
        logs,
        pagination: {
          total,
          page: pageNum,
          pages: Math.ceil(total / pageSize),
          hasMore: skip + logs.length < total,
        },
      },
    });
  }),
);

// ── Live log tail (Server-Sent Events) ────────────────────────────────────────
//
// GET /api/admin/app-logs/tail?level=info
//
// Streams new log entries in real time using Server-Sent Events.
// Works with: curl, browser EventSource, Postman.
//
// Example:
//   curl -N -H "Authorization: Bearer <token>" \
//        "https://yourapp.com/api/admin/app-logs/tail?level=error"
//
// The stream polls MongoDB every 2 seconds for documents newer than the last
// seen timestamp. This approach works on all MongoDB plans (no change streams
// required — change streams need a replica set / Atlas).

/**
 * @swagger
 * /api/admin/app-logs/tail:
 *   get:
 *     summary: Stream application logs (Server-Sent Events)
 *     description: >
 *       Long-lived SSE stream that polls MongoDB every 2 seconds for new log
 *       documents. Responds with text/event-stream, not JSON.
 *     tags: [Admin]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: level
 *         schema: { type: string, enum: [error, warn, info, http, debug], default: info }
 *     responses:
 *       200:
 *         description: SSE stream of log entries
 *         content:
 *           text/event-stream:
 *             schema: { type: string }
 *       401:
 *         description: Not authenticated
 *       403:
 *         description: Not an admin
 */
router.get("/app-logs/tail", can("system.read"), (req, res) => {
  // SSE headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // disable Nginx buffering
  res.flushHeaders();

  const { level = "info" } = req.query;
  const levels = LEVEL_SETS[level] || [level];
  let lastSeen = new Date();
  let active = true;

  const sendEvent = (data) => {
    if (!active) return;
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // Send a heartbeat every 15 s to keep the connection alive through proxies
  const heartbeat = setInterval(() => {
    if (active) res.write(": heartbeat\n\n");
  }, 15_000);

  const poll = async () => {
    if (!active) return;
    try {
      const collection = getAppLogsCollection();
      const docs = await collection
        .find({ level: { $in: levels }, timestamp: { $gt: lastSeen } })
        .sort({ timestamp: 1 })
        .limit(100)
        .toArray();

      if (docs.length > 0) {
        lastSeen = docs[docs.length - 1].timestamp;
        docs.forEach((doc) => sendEvent(doc));
      }
    } catch {
      // DB not ready yet — just wait for next tick
    }

    if (active) setTimeout(poll, 2_000);
  };

  // Start polling
  setTimeout(poll, 500);

  // Clean up when the client disconnects
  req.on("close", () => {
    active = false;
    clearInterval(heartbeat);
  });
});

module.exports = router;
