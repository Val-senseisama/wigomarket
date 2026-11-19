const asyncHandler = require("express-async-handler");
const DispatchProfile = require("../../models/dispatchProfileModel");
const validateMongodbId = require("../../utils/validateMongodbId");

/**
 * @function getDispatchProfile
 * @description One rider profile with its documents, payout account and
 *   owner, for the admin review screen (deep links, and profiles not on the
 *   current list page).
 * @access Admin only
 *
 * Reads Mongo directly rather than the dispatch profile cache: admins need the
 * current state right after approving / verifying.
 */
const getDispatchProfile = asyncHandler(async (req, res) => {
  const { id } = req.params;
  validateMongodbId(id);

  const profile = await DispatchProfile.findById(id).populate(
    "user",
    "fullName firstname lastname email mobile status",
  );
  if (!profile) {
    res.status(404);
    throw new Error("Dispatch profile not found");
  }

  res.json({ success: true, data: profile });
});

module.exports = getDispatchProfile;
