const User = require("../../models/userModel");
const { containsFilter } = require("../../utils/searchRegex");

// Enough to cover any realistic admin search; keeps a one-letter search from
// turning into a huge $in list.
const MAX_MATCHES = 500;

/**
 * Ids of users whose name, email or phone contains `search`, or null when
 * there is no usable search term. Lets admin lists of wallets / dispatch
 * profiles (which only hold a user ref) be searched by owner.
 *
 * @param {unknown} search raw query value
 * @returns {Promise<import("mongoose").Types.ObjectId[] | null>}
 */
const matchingUserIds = async (search) => {
  const rx = containsFilter(search);
  if (!rx) return null;
  const users = await User.find(
    {
      $or: [
        { email: rx },
        { fullName: rx },
        { firstname: rx },
        { lastname: rx },
        { mobile: rx },
      ],
    },
    "_id",
  )
    .limit(MAX_MATCHES)
    .lean();
  return users.map((u) => u._id);
};

module.exports = { matchingUserIds };
