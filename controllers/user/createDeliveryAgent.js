const asyncHandler = require("express-async-handler");
const Validate = require("../../Helpers/Validate");
const { registerAccount, SignupError } = require("./signup");
const { normalizeVehicleType, UI_VEHICLE_TYPES } = require("../../utils/vehicleType");
const { serializeNextOfKin } = require("../../utils/nextOfKin");

const GENDERS = ["male", "female", "other"];

/**
 * @function createDeliveryAgent
 * @description Creates a pending delivery-agent account and emails a
 * verification code (confirm with POST /api/user/verify).
 * @param {string} req.body.email - required
 * @param {string} req.body.mobile - required
 * @param {string} req.body.password - required, at least 6 characters
 * @param {string} req.body.gender - required: male, female or other
 * @param {Object} req.body.nextOfKin - required: { name, mobile }
 * @param {string} req.body.modeOfTransport - required; UI labels accepted (e.g. "motor bike")
 * @param {string} [req.body.image] - Cloudinary URL
 * @param {string} [req.body.fullName]
 * @param {string} [req.body.residentialAddress]
 * @param {string} [req.body.city]
 * @param {string} [req.body.state]
 */
const createDeliveryAgent = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { nextOfKin, image } = body;
  const modeOfTransport = normalizeVehicleType(body.modeOfTransport);

  return registerAccount(req, res, {
    validate: () => {
      // Optional profile photo — must be a Cloudinary URL when supplied
      if (image !== undefined && !Validate.cloudinaryUrl(image)) {
        throw new SignupError(
          "image must be a valid Cloudinary URL. Upload via POST /api/upload/signature (folder: profiles).",
        );
      }
      // Validate.string rather than a truthiness check so a whitespace-only
      // name or mobile is rejected instead of reading back as a
      // filled-in-but-empty contact on GET /api/user/me.
      if (
        !nextOfKin ||
        typeof nextOfKin !== "object" ||
        !Validate.string(nextOfKin.name) ||
        !Validate.string(nextOfKin.mobile)
      ) {
        throw new SignupError("Next of kin information is required for delivery agents");
      }
      if (!body.modeOfTransport) {
        throw new SignupError("Mode of transport is required for delivery agents");
      }
      if (!GENDERS.includes(body.gender)) {
        throw new SignupError("Gender is required for delivery agents");
      }
      // Accept the UI labels (feet, bicycle, car, motor bike, bus) and store the
      // canonical value (e.g. "motor bike" → "motorcycle").
      if (!modeOfTransport) {
        throw new SignupError(`Invalid mode of transport. Must be one of: ${UI_VEHICLE_TYPES.join(", ")}`);
      }
    },
    fields: {
      role: ["dispatch"],
      activeRole: "dispatch",
      gender: body.gender,
      modeOfTransport,
      ...(nextOfKin && typeof nextOfKin === "object" && Validate.string(nextOfKin.name) && Validate.string(nextOfKin.mobile) && {
        nextOfKin: {
          name: nextOfKin.name.trim(),
          // Same 234XXXXXXXXXX form as the rider's own mobile, matching what
          // PUT /api/delivery-agent/account writes.
          mobile: Validate.formatPhone(nextOfKin.mobile),
        },
      }),
      ...(image !== undefined && { image }),
    },
    welcomeSubject: "Welcome to WigoMarket - Start Delivering!",
    message: "Delivery agent account created successfully. Please check your email for your verification code.",
    present: (user) => ({
      _id: user._id,
      email: user.email,
      mobile: user.mobile,
      fullName: user.fullName,
      image: user.image,
      role: user.role,
      activeRole: user.activeRole,
      gender: user.gender,
      status: user.status,
      nextOfKin: serializeNextOfKin(user.nextOfKin),
      modeOfTransport: user.modeOfTransport,
    }),
  });
});

module.exports = createDeliveryAgent;
