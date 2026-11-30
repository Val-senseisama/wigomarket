const createBuyer = require("./createBuyer");

/**
 * @function createUser
 * @description Legacy POST /api/user/register — the buyer sign-up.
 * @deprecated Use createBuyer, createSeller, or createDeliveryAgent instead
 */
module.exports = createBuyer;
