const initializePayment = require('./initializePayment');
const verifyPayment = require('./verifyPayment');
const getPaymentStatus = require('./getPaymentStatus');
const generatePaymentReceipt = require('./generatePaymentReceipt');
const generateTransactionStatement = require('./generateTransactionStatement');
const generateVATReport = require('./generateVATReport');

module.exports = {
  initializePayment,
  verifyPayment,
  getPaymentStatus,
  generatePaymentReceipt,
  generateTransactionStatement,
  generateVATReport
};
