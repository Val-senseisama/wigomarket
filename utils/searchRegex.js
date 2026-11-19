/**
 * Safe "contains" search for user-supplied text.
 *
 * Passing raw query input to `$regex` lets a search like "+234" (an invalid
 * pattern) crash the request with a 500, and lets crafted patterns run
 * catastrophic backtracking. Always escape first.
 */

const MAX_TERM_LENGTH = 100;

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Case-insensitive contains-match for a Mongo filter, or null when there is
 * nothing to search (missing, blank, or not a string — e.g. a repeated
 * `?search=a&search=b` arrives as an array and is ignored).
 *
 * @param {unknown} value
 * @returns {{ $regex: string, $options: "i" } | null}
 */
const containsFilter = (value) => {
  if (typeof value !== "string") return null;
  const term = value.trim().slice(0, MAX_TERM_LENGTH);
  if (!term) return null;
  return { $regex: escapeRegex(term), $options: "i" };
};

module.exports = { escapeRegex, containsFilter };
