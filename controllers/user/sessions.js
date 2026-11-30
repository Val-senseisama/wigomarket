const asyncHandler = require("express-async-handler");
const validateMongodbId = require("../../utils/validateMongodbId");
const audit = require("../../services/auditService");
const Session = require("../../models/sessionModel");
const {
  listSessions,
  revokeSession,
  revokeAllSessions,
  clearRefreshCookie,
} = require("../../services/sessionService");

/**
 * GET /api/user/sessions — the caller's signed-in devices, newest activity
 * first. `current` marks the one making this request.
 */
const listMySessions = asyncHandler(async (req, res) => {
  const sessions = await listSessions(req.user._id, req.sessionId);
  res.json({ success: true, data: sessions });
});

/**
 * DELETE /api/user/sessions/:sessionId — sign one device out. Revoking the
 * current session is allowed and behaves like logout.
 */
const revokeMySession = asyncHandler(async (req, res) => {
  const { sessionId } = req.params;
  validateMongodbId(sessionId);

  const session = await Session.findOne({ _id: sessionId, user: req.user._id, revokedAt: null }).select("_id");
  if (!session) {
    return res.status(404).json({ success: false, message: "Session not found" });
  }

  await revokeSession(session._id, "revoked_by_user");
  const current = String(session._id) === String(req.sessionId);
  if (current) clearRefreshCookie(res);

  audit.log({
    action: "user.session_revoked",
    actor: audit.actor(req),
    resource: { type: "user", id: req.user._id },
    metadata: { sessionId: String(session._id), current },
  });

  res.json({ success: true, message: current ? "Signed out" : "Device signed out" });
});

/**
 * DELETE /api/user/sessions — sign out every device except this one.
 */
const revokeOtherSessions = asyncHandler(async (req, res) => {
  const revoked = await revokeAllSessions(req.user._id, "revoked_by_user", {
    exceptSessionId: req.sessionId,
  });

  audit.log({
    action: "user.sessions_revoked",
    actor: audit.actor(req),
    resource: { type: "user", id: req.user._id },
    metadata: { revoked },
  });

  res.json({ success: true, message: "Other devices signed out", data: { revoked } });
});

module.exports = { listMySessions, revokeMySession, revokeOtherSessions };
