const createStore = require('./createStore');
const getAStore = require('./getAStore');
const getStoreCategories = require('./getStoreCategories');
const getAllStores = require('./getAllStores');
const getMyStore = require('./getMyStore');
const updateBankDetails = require('./updateBankDetails');
const updateOrderStatus = require('./updateOrderStatus');
const getPopularSellers = require('./getPopularSellers');
const getNearbySellers = require('./getNearbySellers');
const getSellerStats = require('./getSellerStats');
const getStoreOrders = require('./getStoreOrders');
const getStoreOrderDetail = require('./getStoreOrderDetail');
const contactCustomer = require('./contactCustomer');
const getBusinessAnalytics = require('./getBusinessAnalytics');
const getStoreEarnings = require('./getStoreEarnings');
const getRecentEarnings = require('./getRecentEarnings');
const getRecentOrders = require('./getRecentOrders');
const updateMyStore = require('./updateMyStore');
const { getStoreSettings, updateStoreSettings } = require('./storeSettings');
const { getStoreReviews, createStoreReview } = require('./storeReviews');

module.exports = {
  createStore,
  getAStore,
  getStoreCategories,
  getAllStores,
  getMyStore,
  updateBankDetails,
  updateOrderStatus,
  getPopularSellers,
  getNearbySellers,
  getSellerStats,
  getStoreOrders,
  getStoreOrderDetail,
  contactCustomer,
  getBusinessAnalytics,
  getStoreEarnings,
  getRecentEarnings,
  getRecentOrders,
  updateMyStore,
  getStoreSettings,
  getStoreReviews,
  createStoreReview,
  updateStoreSettings
};
