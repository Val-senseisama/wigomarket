const User = require("../../models/userModel");
const Token = require("../../models/tokensModel");
const asyncHandler = require("express-async-handler");
const validateMongodbId = require("../../utils/validateMongodbId");
const jwt = require("jsonwebtoken");
const sendEmail = require("../../controllers/emailController");
const crypto = require("crypto");
const Cart = require("../../models/cartModel");
const Validate = require("../../Helpers/Validate");
const Order = require("../../models/orderModel");
const Product = require("../../models/productModel");
const Store = require("../../models/storeModel");
const Wallet = require("../../models/walletModel");
const uniqid = require("uniqid");
const { ThrowError, MakeID } = require("../../Helpers/Helpers");
const { serializeNextOfKin } = require("../../utils/nextOfKin");
const { permissionsOf } = require("../../utils/adminPermissions");
const appConfig = require("../../config/appConfig");

/**
 * @function getCurrentUser
 * @description Get current authenticated user's information
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Object} req.user - Authenticated user from middleware
 * @returns {Object} - Current user information
 * @throws {Error} - Throws error if user not found
 */
const getCurrentUser = asyncHandler(async (req, res) => {
  try {
    const user = req.user;

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Populate related data based on user roles
    let populatedUser = { ...user.toObject() };

    // If user is a seller, populate store information
    if (user.role.includes("seller")) {
      const store = await Store.findOne({ owner: user._id }).select(
        "name image address balance status",
      );
      populatedUser.store = store;
    }

    // If user is dispatch, populate dispatch profile
    if (user.role.includes("dispatch")) {
      const DispatchProfile = require("../../models/dispatchProfileModel");
      const dispatchProfile = await DispatchProfile.findOne({
        user: user._id,
      }).select("vehicleInfo availability rating earnings status isActive");
      populatedUser.dispatchProfile = dispatchProfile;

      // Next of kin and mode of transport are rider-only fields the "Edit
      // profile" screen renders and PUT /api/delivery-agent/account writes back.
      // Emit the full shape always, with "not set" as null whether the
      // subdocument is missing or holds a blank string, so the screen can
      // always show the user what they are editing. See utils/nextOfKin.
      populatedUser.nextOfKin = serializeNextOfKin(user.nextOfKin);
      populatedUser.modeOfTransport = user.modeOfTransport ?? null;
    }

    // Wallet setup state, so the dashboard and the PIN navigation flow can
    // branch without a separate GET /wallet call. Wallet creation is optional
    // during onboarding, hence hasWallet as well as hasWithdrawalPin.
    //
    // One aggregate rather than two exists() calls: /me is hit on every app
    // launch. withdrawalPin.hash is select:false and the $type comparison is
    // evaluated server-side, so the hash never enters application memory.
    //
    // Note both flags are needed to disambiguate: hasWithdrawalPin is false
    // both for "no wallet" and for "wallet, no PIN yet".
    const [walletState] = await Wallet.aggregate([
      { $match: { user: user._id } },
      {
        $project: {
          _id: 0,
          hasWithdrawalPin: { $eq: [{ $type: "$withdrawalPin.hash" }, "string"] },
        },
      },
    ]);

    populatedUser.hasWallet = Boolean(walletState);
    populatedUser.hasWithdrawalPin = Boolean(walletState?.hasWithdrawalPin);

    res.json({
      success: true,
      data: {
        user: populatedUser,
        roles: user.role,
        activeRole: user.activeRole,
        permissions: {
          canSell: user.role.includes("seller"),
          canDispatch: user.role.includes("dispatch"),
          isAdmin: user.role.includes("admin"),
          isBuyer: user.role.includes("buyer"),
        },
        twoFactorEnabled: Boolean(user.twoFactorEnabled),
        ...(user.role.includes("admin") && {
          admin: {
            adminRole: user.adminRole || null,
            permissions: permissionsOf(user),
            // Admin endpoints answer 403 2fa_setup_required until it is on.
            twoFactorRequired: appConfig.admin.require2fa,
          },
        }),
      },
    });
  } catch (error) {
    throw new Error(error);
  }

});

module.exports = getCurrentUser;
