const asyncHandler = require("express-async-handler");
const User = require("../../models/userModel");
const audit = require("../../services/auditService");
const validateMongodbId = require("../../utils/validateMongodbId");
const { ADMIN_ROLES } = require("../../utils/adminPermissions");
const { revokeAllSessions } = require("../../services/sessionService");

const VALID_ROLES = ["seller", "buyer", "dispatch", "admin"];

/**
 * @function updateUserRoles
 * @description Replace a user's role array. Validates against the schema enum.
 *   If the user's current activeRole is removed, it falls back to the first
 *   remaining role.
 * @access Admin with users.roles (super_admin)
 *
 * Body: { roles: ["buyer", "seller"], adminRole?: "finance" }
 *   adminRole is required when roles include "admin" and the user has none
 *   yet; it is cleared when "admin" is removed. Losing admin rights (or
 *   changing adminRole) signs the user out everywhere.
 */
const updateUserRoles = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { roles, adminRole } = req.body || {};
  validateMongodbId(id);

  if (!Array.isArray(roles) || roles.length === 0) {
    res.status(400);
    throw new Error("roles must be a non-empty array");
  }

  const invalid = roles.filter((r) => !VALID_ROLES.includes(r));
  if (invalid.length > 0) {
    res.status(400);
    throw new Error(`Invalid role(s): ${invalid.join(", ")}`);
  }

  // An admin dropping their own admin role would lock themselves out mid-session.
  if (String(id) === String(req.user._id) && !roles.includes("admin")) {
    res.status(400);
    throw new Error("You can't remove your own admin role");
  }

  if (adminRole !== undefined && !ADMIN_ROLES.includes(adminRole)) {
    res.status(400);
    throw new Error(`adminRole must be one of: ${ADMIN_ROLES.join(", ")}`);
  }

  // A super admin demoting themselves could leave nobody able to grant roles.
  if (String(id) === String(req.user._id) && adminRole !== undefined && adminRole !== req.user.adminRole) {
    res.status(400);
    throw new Error("You can't change your own admin role");
  }

  const user = await User.findById(id).select("role activeRole email adminRole");
  if (!user) {
    res.status(404);
    throw new Error("User not found");
  }

  const before = { role: user.role, activeRole: user.activeRole, adminRole: user.adminRole ?? null };
  const dedupedRoles = [...new Set(roles)];
  const isAdminNow = dedupedRoles.includes("admin");
  const nextAdminRole = isAdminNow ? adminRole ?? user.adminRole : undefined;
  if (isAdminNow && !nextAdminRole) {
    res.status(400);
    throw new Error(`adminRole is required when granting admin (one of: ${ADMIN_ROLES.join(", ")})`);
  }
  // If the current activeRole is no longer granted, fall back to the first role.
  const activeRole = dedupedRoles.includes(user.activeRole)
    ? user.activeRole
    : dedupedRoles[0];

  // findByIdAndUpdate avoids the userModel pre-save hook, which re-hashes the
  // password on every .save() and would otherwise lock the user out.
  const updated = await User.findByIdAndUpdate(
    id,
    {
      $set: { role: dedupedRoles, activeRole, ...(nextAdminRole && { adminRole: nextAdminRole }) },
      ...(!nextAdminRole && { $unset: { adminRole: 1 } }),
    },
    { new: true },
  ).select("role activeRole email adminRole");

  // Fewer powers take effect now, not when old sessions expire.
  const lostAdmin = user.role.includes("admin") && !isAdminNow;
  const adminRoleChanged = isAdminNow && before.adminRole && before.adminRole !== nextAdminRole;
  if (lostAdmin || adminRoleChanged) await revokeAllSessions(updated._id, "admin_role_changed");

  audit.log({
    action: "admin.user.roles_updated",
    actor: audit.actor(req),
    resource: { type: "user", id: updated._id, displayName: updated.email },
    changes: {
      before,
      after: { role: updated.role, activeRole: updated.activeRole, adminRole: updated.adminRole ?? null },
    },
  });

  res.json({
    success: true,
    message: "User roles updated",
    data: {
      _id: updated._id,
      role: updated.role,
      activeRole: updated.activeRole,
      adminRole: updated.adminRole ?? null,
    },
  });
});

module.exports = updateUserRoles;
