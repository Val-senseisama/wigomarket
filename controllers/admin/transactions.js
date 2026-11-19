const asyncHandler = require("express-async-handler");
const mongoose = require("mongoose");
const Transaction = require("../../models/transactionModel");
const { parseDateRange } = require("../../utils/dateRange");
const { escapeRegex } = require("../../utils/searchRegex");

/**
 * Read-only views of the double-entry ledger (Transaction collection) for
 * admins: what money moved, between which accounts, for whom.
 *
 * Nothing here writes or sums money; amounts are returned exactly as stored.
 */

const TYPES = Transaction.schema.path("type").enumValues;
const STATUSES = Transaction.schema.path("status").enumValues;
const ACCOUNTS = Transaction.schema.path("entries").schema.path("account").enumValues;

const USER_FIELDS = "fullName firstname lastname email";

class LedgerQueryError extends Error {
  constructor(message) {
    super(message);
    this.statusCode = 400;
  }
}

const oneOf = (name, value, allowed) => {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new LedgerQueryError(`${name} must be one of: ${allowed.join(", ")}`);
  }
  return value;
};

const objectId = (name, value) => {
  if (value === undefined || value === "") return undefined;
  if (!mongoose.isValidObjectId(value)) throw new LedgerQueryError(`${name} must be a valid id`);
  return new mongoose.Types.ObjectId(String(value));
};

/** Build the Mongo filter from the query string; throws LedgerQueryError on bad input. */
const buildFilter = (query) => {
  const type = oneOf("type", query.type, TYPES);
  const status = oneOf("status", query.status, STATUSES);
  const account = oneOf("account", query.account, ACCOUNTS);
  const userId = objectId("userId", query.userId);
  const orderId = objectId("orderId", query.orderId);

  const dates = parseDateRange(query.dateFrom, query.dateTo);
  if (dates.error) throw new LedgerQueryError(dates.error);

  const and = [];
  if (type) and.push({ type });
  if (status) and.push({ status });
  // account + userId on the same entry when both are given ("this seller's
  // wallet"), otherwise either on any entry.
  if (account && userId) and.push({ entries: { $elemMatch: { account, userId } } });
  else if (account) and.push({ "entries.account": account });
  else if (userId) and.push({ "entries.userId": userId });
  if (orderId) and.push({ "relatedEntity.type": "order", "relatedEntity.id": orderId });
  if (Object.keys(dates.filter).length) and.push(dates.filter);

  // Ids are machine-generated; match a prefix of transactionId / reference.
  if (typeof query.search === "string" && query.search.trim()) {
    const prefix = { $regex: `^${escapeRegex(query.search.trim().slice(0, 100))}`, $options: "i" };
    and.push({ $or: [{ transactionId: prefix }, { reference: prefix }] });
  }

  return and.length ? { $and: and } : {};
};

/**
 * @function listTransactions
 * @access Admin only
 * Query: type, status, account, userId, orderId, search, dateFrom, dateTo, page, limit
 */
const listTransactions = asyncHandler(async (req, res) => {
  let filter;
  try {
    filter = buildFilter(req.query);
  } catch (err) {
    if (err instanceof LedgerQueryError) {
      return res.status(400).json({ success: false, message: err.message });
    }
    throw err;
  }

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
  const skip = (page - 1) * limit;

  const [transactions, total] = await Promise.all([
    Transaction.find(filter)
      .populate("entries.userId", USER_FIELDS)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Transaction.countDocuments(filter),
  ]);

  res.json({
    success: true,
    data: {
      transactions,
      pagination: {
        total,
        page,
        pages: Math.ceil(total / limit),
        hasMore: skip + transactions.length < total,
      },
      filters: { types: TYPES, statuses: STATUSES, accounts: ACCOUNTS },
    },
  });
});

/**
 * @function getTransaction
 * @access Admin only
 * One ledger transaction by its transactionId, with the transactions that
 * reference it (reversals, refunds of a rejected withdrawal).
 */
const getTransaction = asyncHandler(async (req, res) => {
  const transactionId = String(req.params.transactionId);
  const transaction = await Transaction.findOne({ transactionId })
    .populate("entries.userId", USER_FIELDS)
    .populate("audit.createdBy audit.approvedBy audit.reversedBy", USER_FIELDS)
    .lean();
  if (!transaction) {
    return res.status(404).json({ success: false, message: "Transaction not found" });
  }

  const related = await Transaction.find(
    { "metadata.originalTransactionId": transactionId },
    "transactionId type status totalAmount currency createdAt",
  )
    .sort({ createdAt: 1 })
    .lean();

  res.json({ success: true, data: { transaction, related } });
});

module.exports = { listTransactions, getTransaction, TYPES, STATUSES, ACCOUNTS };
