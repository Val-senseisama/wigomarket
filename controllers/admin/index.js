const getOverview = require("./getOverview");

// Users
const listUsers = require("./listUsers");
const getUserDetail = require("./getUserDetail");
const updateUserRoles = require("./updateUserRoles");
const setUserStatus = require("./setUserStatus");

// Dispatch profiles
const listDispatchProfiles = require("./listDispatchProfiles");
const approveDispatchProfile = require("./approveDispatchProfile");
const rejectDispatchProfile = require("./rejectDispatchProfile");
const suspendDispatchProfile = require("./suspendDispatchProfile");
const verifyDispatchDocument = require("./verifyDispatchDocument");
const getDispatchProfile = require("./getDispatchProfile");

// Stores
const listStores = require("./listStores");
const setStoreStatus = require("./setStoreStatus");
const getStoreDetail = require("./getStoreDetail");

// Orders
const listOrders = require("./listOrders");
const getOrderDetail = require("./getOrderDetail");
const contactCustomer = require("./contactCustomer");

// Wallets
const listWallets = require("./listWallets");
const setWalletStatus = require("./setWalletStatus");
const updateWalletLimits = require("./updateWalletLimits");

// Ledger
const { listTransactions, getTransaction } = require("./transactions");

module.exports = {
  getOverview,
  listUsers,
  getUserDetail,
  updateUserRoles,
  setUserStatus,
  listDispatchProfiles,
  approveDispatchProfile,
  rejectDispatchProfile,
  suspendDispatchProfile,
  verifyDispatchDocument,
  getDispatchProfile,
  listStores,
  setStoreStatus,
  getStoreDetail,
  listOrders,
  getOrderDetail,
  contactCustomer,
  listWallets,
  setWalletStatus,
  updateWalletLimits,
  listTransactions,
  getTransaction,
};
