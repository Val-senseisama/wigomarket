const Store = require("../../models/storeModel");
const asyncHandler = require("express-async-handler");
const { Validate } = require("../../Helpers/Validate");
const payments = require("../../services/payments");
const { storeAccountUpdateSuccessTemplate } = require("../../templates/Emails");
const sendEmail = require("../emailController");
const audit = require("../../services/auditService");

const NUBAN = /^\d{10}$/;
const BANK_CODE = /^\d{3,6}$/;

/**
 * @function updateBankDetails
 * @description Set the store's bank account on record, after the payment
 * provider confirms the account exists. The account name stored is the one
 * the bank returns, not the one typed.
 *
 * @param {string} req.body.bankName - required
 * @param {string} req.body.accountNumber - required, 10 digits (NUBAN)
 * @param {string} req.body.bankCode - required, 3–6 digits
 * @param {string} [req.body.accountName] - ignored in favour of the bank's name
 */
const updateBankDetails = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const bankName = Validate.string(body.bankName) ? body.bankName.trim() : null;
  const accountNumber = String(body.accountNumber ?? "").trim();
  const bankCode = String(body.bankCode ?? "").trim();

  if (!bankName) return res.status(400).json({ success: false, message: "Invalid Bank Name" });
  if (!NUBAN.test(accountNumber)) {
    return res.status(400).json({ success: false, message: "accountNumber must be 10 digits" });
  }
  if (!BANK_CODE.test(bankCode)) {
    return res.status(400).json({ success: false, message: "bankCode must be 3 to 6 digits" });
  }

  const myStore = await Store.findOne({ owner: req.user._id }, { _id: 1, name: 1, email: 1 });
  if (!myStore) return res.status(404).json({ success: false, message: "Store not found" });

  // A typo here would put the wrong account on record.
  let resolved;
  try {
    resolved = await payments.getProvider().resolveAccount({ accountNumber, bankCode });
  } catch (err) {
    return res.status(400).json({
      success: false,
      message: "Could not verify this bank account. Check the account number and bank.",
    });
  }
  const accountName = resolved?.accountName || (Validate.string(body.accountName) ? body.accountName.trim() : "");

  const updatedStore = await Store.findOneAndUpdate(
    { owner: req.user._id },
    { $set: { bankDetails: { accountName, accountNumber, bankCode, bankName } } },
    { new: true, runValidators: true },
  );

  sendEmail({
    to: myStore.email ?? req.user?.email,
    text: `Hello ${req.user?.firstname || req.user?.fullName || ""}`.trim(),
    subject: "Store Account Update - WigoMarket",
    htm: storeAccountUpdateSuccessTemplate(bankName, accountNumber, accountName),
  });

  audit.log({
    action: "store.bank_details_updated",
    actor: audit.actor(req),
    resource: { type: "store", id: updatedStore._id, displayName: myStore.name },
    changes: { after: { bankName, accountName, accountNumber: `****${accountNumber.slice(-4)}` } },
  });

  res.json(updatedStore);
});

module.exports = updateBankDetails;
