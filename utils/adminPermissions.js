/**
 * Admin roles and what each may do.
 *
 * Every admin account (role "admin") has one `adminRole`. Admin endpoints name
 * the permission they need (middleware/authMiddleware requirePermission); an
 * admin whose adminRole lacks it gets 403. An admin with no adminRole only
 * sees the overview — `npm run seed:admin` makes an account super_admin.
 *
 * ".read" permissions see data; ".manage" ones change it.
 */

const ADMIN_ROLES = ["super_admin", "finance", "support", "moderator"];

const PERMISSIONS = [
  "overview",
  "users.read",
  "users.manage", // block, unblock, status, delete
  "users.roles", // grant or remove roles, set adminRole
  "stores.read",
  "stores.manage",
  "orders.read",
  "orders.manage", // contact the customer, override the order status
  "dispatch.read",
  "dispatch.manage", // approve, reject, suspend riders; verify their documents
  "verifications.read",
  "catalog.manage", // product moderation, categories, reviews
  "finance.read", // wallets, ledger, withdrawals, bank accounts, bills, VAT
  "finance.manage", // reversals, adjustments, reconciliation, limits, payouts
  "refunds.read",
  "refunds.manage",
  "support.read",
  "support.manage",
  "system.read", // audit log, app logs, cache stats
  "system.manage",
];

const ROLE_PERMISSIONS = {
  super_admin: PERMISSIONS,
  finance: [
    "overview",
    "users.read",
    "stores.read",
    "orders.read",
    "verifications.read",
    "finance.read",
    "finance.manage",
    "refunds.read",
    "refunds.manage",
    "system.read",
  ],
  support: [
    "overview",
    "users.read",
    "users.manage",
    "stores.read",
    "orders.read",
    "orders.manage",
    "dispatch.read",
    "verifications.read",
    "finance.read",
    "refunds.read",
    "refunds.manage",
    "support.read",
    "support.manage",
  ],
  moderator: [
    "overview",
    "users.read",
    "stores.read",
    "stores.manage",
    "orders.read",
    "dispatch.read",
    "dispatch.manage",
    "verifications.read",
    "catalog.manage",
    "support.read",
  ],
};

/** The permissions of a user (none unless they hold the admin role). */
const permissionsOf = (user) => {
  if (!(user?.role || []).includes("admin")) return [];
  return ROLE_PERMISSIONS[user.adminRole] || ["overview"];
};

const hasPermission = (user, permission) => permissionsOf(user).includes(permission);

/**
 * Whether `actor` may block, unblock, change the status of, or delete the
 * account `targetId`. Accounts holding the admin role can only be acted on by
 * an admin with users.roles (super_admin), so a support admin can't lock out
 * or delete the people above them.
 * @returns {Promise<boolean>}
 */
const mayManageUser = async (actor, targetId) => {
  if (hasPermission(actor, "users.roles")) return true;
  const target = await require("mongoose").model("User").findById(targetId).select("role").lean();
  return !(target && Array.isArray(target.role) && target.role.includes("admin"));
};

const ADMIN_TARGET_FORBIDDEN = {
  success: false,
  message: "Only a super admin can change another admin's account",
};

module.exports = { ADMIN_ROLES, PERMISSIONS, ROLE_PERMISSIONS, permissionsOf, hasPermission, mayManageUser, ADMIN_TARGET_FORBIDDEN };
