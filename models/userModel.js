const mongoose = require("mongoose"); // Erase if already required
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const { normalizeVehicleType } = require("../utils/vehicleType");

// Credentials and one-time secrets: never part of any response. Applies to
// res.json(userDoc) and populated users. `.lean()` queries skip transforms, so
// those must `.select(User.SECRET_FIELDS_EXCLUSION)` instead.
const SECRET_FIELDS = [
  "password",
  "twoFactor",
  "refreshToken",
  "passwordRefreshToken",
  "passwordResetToken",
  "passwordResetExpires",
  "passwordResetExpiresAt",
];

function stripSecrets(doc, ret) {
  for (const field of SECRET_FIELDS) delete ret[field];
  return ret;
}

// Declare the Schema of the Mongo model
var userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
    },
    firstname: {
      type: String,
    },
    lastname: {
      type: String,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      // Canonical form; lookups normalise with Validate.normalizeEmail.
      trim: true,
      lowercase: true,
    },
    mobile: {
      type: String,
      required: false, // Made optional for Google auth users
      unique: true,
      sparse: true, // Allows multiple null values
    },
    firebaseUid: {
      type: String,
      unique: true,
      sparse: true, // Allows multiple null values
    },
    role: {
      type: [String], // Array of strings
      enum: ["seller", "buyer", "dispatch", "admin"], // Valid roles
      default: ["buyer"], // Default role is 'buyer'
    },
    activeRole: {
      type: String,
      enum: ["seller", "buyer", "dispatch", "admin"],
      default: "buyer", // Default active role
    },
    // What an admin may do (utils/adminPermissions). Only meaningful with the
    // "admin" role.
    adminRole: {
      type: String,
      enum: ["super_admin", "finance", "support", "moderator"],
    },
    // Two-factor sign-in (services/twoFactorService). The flag is public to the
    // account; the secrets are not (SECRET_FIELDS).
    twoFactorEnabled: {
      type: Boolean,
      default: false,
    },
    twoFactor: {
      secret: String, // AES-256-GCM encrypted TOTP secret
      pendingSecret: String, // encrypted, during setup until confirmed
      recoveryCodes: [String], // SHA-256 of each unused recovery code
      lastUsedStep: Number, // TOTP step of the last accepted code (no replay)
      enabledAt: Date,
      // The live sign-in challenge (services/twoFactorService issueChallenge):
      // a challenge is accepted only while its nonce matches, and the nonce is
      // cleared on success or after too many wrong codes.
      challengeNonce: String,
      challengeAttempts: Number,
    },

    // Google sign-in accounts have no password (controllers/user/googleAuth).
    password: {
      type: String,
      required: function () {
        return !this.firebaseUid;
      },
    },
    address: {
      type: String,
    },
    residentialAddress: {
      type: String,
    },
    // Saved delivery addresses with map coordinates
    savedAddresses: [
      {
        label: {
          type: String,
          default: "Home", // 'Home', 'Office', etc.
        },
        formattedAddress: {
          type: String,
          required: true,
        },
        location: {
          type: {
            type: String,
            enum: ["Point"],
            default: "Point",
          },
          coordinates: {
            type: [Number], // [longitude, latitude]
          },
        },
        isDefault: {
          type: Boolean,
          default: false,
        },
      },
    ],
    city: {
      type: String,
    },
    state: {
      type: String,
    },
    // "Save this information for next time" on the checkout screens. Prefills
    // GET /api/checkout; written only by PUT /api/checkout/profile.
    checkoutProfile: {
      firstName: { type: String, trim: true },
      lastName: { type: String, trim: true },
      phone: { type: String, trim: true },
      additionalPhone: { type: String, trim: true },
      address: { type: String, trim: true },
      state: { type: String, trim: true },
      city: { type: String, trim: true },
      location: {
        lat: Number,
        lng: Number,
      },
      deliveryMethod: { type: String, enum: ["self_delivery", "delivery_agent"] },
      paymentMethod: { type: String, enum: ["online", "cash"] },
      updatedAt: Date,
    },
    image: {
      type: String,
    },
    status: {
      type: String,
      enum: ["active", "pending", "blocked", "deleted"],
      default: "pending",
    },
    // Set when the user deletes their own account (DELETE /api/user/me). The
    // row is kept, anonymised, so orders and ledger entries still resolve.
    deletedAt: {
      type: Date,
    },
    // A requested email change awaiting its OTP (POST /api/user/verify-email-change).
    // `email` keeps the verified address until then.
    pendingEmail: {
      type: String,
    },
    isBlocked: {
      type: Boolean,
      default: false,
    },
    cart: {
      type: Array,
      default: [],
    },
    nickname: {
      type: String,
    },
    gender: {
      type: String,
      enum: ["male", "female", "other"],
    },
    store: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
    },
    dispatchProfile: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DispatchProfile",
    },
    // Delivery agent specific fields
    nextOfKin: {
      name: {
        type: String,
      },

      mobile: {
        type: String,
      },
    },
    modeOfTransport: {
      type: String,
      enum: [
        "bike",
        "motorcycle",
        "car",
        "van",
        "truck",
        "bicycle",
        "feet",
        "bus",
      ],
      // Accept UI labels ("motor bike") and store the canonical value.
      set: (v) => normalizeVehicleType(v) || v,
    },
    // FCM tokens for push notifications
    fcmTokens: [
      {
        token: {
          type: String,
          required: true,
        },
        deviceType: {
          type: String,
          enum: ["android", "ios", "web"],
          required: true,
        },
        deviceId: {
          type: String,
          required: true,
        },
        lastUsed: {
          type: Date,
          default: Date.now,
        },
        isActive: {
          type: Boolean,
          default: true,
        },
      },
    ],
    passwordChangedAt: Date,
    passwordRefreshToken: String,
    passwordResetExpiresAt: Date,
  },
  {
    timestamps: true,
    toJSON: { transform: stripSecrets },
    toObject: { transform: stripSecrets },
  },
);

// Hash only when the password itself was set or changed. Any other save()
// (FCM token registration, Google account linking...) used to hash the stored
// hash again, so the user's real password stopped working.
//
// A changed password on an existing account also stamps passwordChangedAt,
// which retires every access token issued before it (see
// issuedBeforePasswordChange). New accounts are left unstamped.
//
// JWT iat has one-second resolution, so the stamp is the start of the *next*
// second: every token issued up to and including the second of the change is
// retired, with no same-second window. Tokens handed back by the change itself
// are signed with iat = the stamp (sessionService.accessIat).
userSchema.pre(`save`, async function () {
  if (!this.isModified("password") || !this.password) return;
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
  if (!this.isNew) this.passwordChangedAt = new Date((Math.floor(Date.now() / 1000) + 1) * 1000);
});

userSchema.methods.isPasswordMatched = async function (enteredPassword) {
  if (!this.password || typeof enteredPassword !== "string") return false;
  return await bcrypt.compare(enteredPassword, this.password);
};

/**
 * True when a JWT with this `iat` (seconds) was issued before the password was
 * last changed, so it must no longer be accepted. A missing iat counts as
 * stale once a password change is on record.
 */
userSchema.methods.issuedBeforePasswordChange = function (iat) {
  if (!this.passwordChangedAt) return false;
  if (typeof iat !== "number") return true;
  return iat < Math.floor(this.passwordChangedAt.getTime() / 1000);
};

//Export the model
const User = mongoose.model("User", userSchema);
User.SECRET_FIELDS = SECRET_FIELDS;
User.SECRET_FIELDS_EXCLUSION = SECRET_FIELDS.map((f) => `-${f}`).join(" ");
module.exports = User;
