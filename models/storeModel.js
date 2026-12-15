const mongoose = require("mongoose"); // Erase if already required

// Declare the Schema of the Mongo model
var storeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    image: {
      type: String,
    },
    email: {
      type: String,
      unique: true,
    },
    mobile: {
      type: String,
      required: true,
      unique: true,
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    address: {
      type: String,
    },
    // GeoJSON location for map display & geospatial queries.
    // NOTE: do not default `type` to "Point" — Mongoose would then persist
    // `location: { type: "Point" }` with no coordinates for stores created
    // without a geocoded address, producing invalid GeoJSON that makes the
    // 2dsphere index throw "Can't extract geo keys". The whole `location`
    // object must be omitted (or carry valid coordinates) instead.
    location: {
      type: {
        type: String,
        enum: ["Point"],
      },
      coordinates: {
        type: [Number], // [longitude, latitude]
        default: undefined,
      },
      formattedAddress: {
        type: String,
      },
    },
    businessType: {
      type: String,
      required: true,
      index: true,
    },
    city: {
      type: String,
      required: true,
    },
    state: {
      type: String,
      required: true,
    },
    ownerNIN: {
      type: String, // URL/Ref to image
      required: true,
    },
    description: {
      type: String,
    },
    // Not maintained — always 0. Public reads compute the shop's rating from
    // its product reviews plus sellerRating (utils/storeRating).
    rating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      count:   { type: Number, default: 0, min: 0 },
    },
    // Reviews of the seller itself (POST /api/store/:id/reviews), kept in
    // step by models/storeReviewModel's hooks. Active reviews only.
    sellerRating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      count:   { type: Number, default: 0, min: 0 },
    },
    status: {
      type: String,
      enum: ["pending", "active", "suspended"],
      default: "pending",
    },
    // Seller-controlled shop visibility (PUT /api/store/settings). A hidden
    // shop and all its products are off every public listing, its page
    // returns 404 and checkout is refused; the seller still sees everything.
    // Independent of the admin-controlled `status` (a suspended shop is hidden
    // too). See utils/storeVisibility.
    isVisible: {
      type: Boolean,
      default: true,
    },
    // Weekly opening hours, for display only — orders are accepted at any time.
    // `days` holds one entry per weekday; a day that is absent or has
    // isOpen: false is closed. close < open means the shop closes after
    // midnight. Unset until the seller saves hours. See utils/storeSettings.
    openingHours: {
      timezone: { type: String, default: "Africa/Lagos" },
      days: {
        type: [
          {
            _id: false,
            day: {
              type: String,
              enum: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
              required: true,
            },
            isOpen: { type: Boolean, default: true },
            open: { type: String }, // "HH:mm", 24-hour
            close: { type: String },
          },
        ],
        default: undefined,
      },
    },
    // How buyers can receive orders from this shop. Enforced at checkout:
    // "delivery" = rider delivery (order deliveryMethod delivery_agent),
    // "pickup" = buyer collects (deliveryMethod self_delivery).
    fulfilmentOptions: {
      type: [{ type: String, enum: ["delivery", "pickup"] }],
      default: ["delivery", "pickup"],
    },
    // Strings: NUBANs and bank codes have leading zeros ("0123456789", "044").
    // Owner-only (utils/storeSettings PRIVATE_STORE_FIELDS). Seller payouts go
    // to the wallet's bank accounts; this is the store's account on record.
    bankDetails: {
      accountName: { type: String },
      bankCode: { type: String, match: /^\d{3,6}$/ },
      bankName: { type: String },
      accountNumber: { type: String, match: /^\d{10}$/ },
    },
  },
  {
    timestamps: true,
  },
);

// Geospatial index for nearby store queries
storeSchema.index({ location: "2dsphere" });

//Export the model
module.exports = mongoose.model("Store", storeSchema);
