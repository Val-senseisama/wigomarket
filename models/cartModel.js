const mongoose = require("mongoose"); // Erase if already required

// Declare the Schema of the Mongo model
var cartSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    products: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },
        count: Number,
        price: Number,
        released: {
          type: String,
          default: "No",
          enum: ["No", "Yes"],
        },
        store: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Store",
        },
        // The version chosen on a "variable" product (null for a single one).
        // `options` is the source of truth: a seller's variant edit replaces
        // variant ids, so the line is re-matched by its option combination
        // (utils/productVariants.findVariant). `variant` is the id last seen.
        variant: {
          type: mongoose.Schema.Types.ObjectId,
          default: null,
        },
        options: [
          {
            name: { type: String, trim: true },
            value: { type: String, trim: true },
            _id: false,
          },
        ],
        // "Add Order" / "Remove Order" on the cart screen. Only selected,
        // available lines are checked out; they leave the cart once ordered.
        selected: {
          type: Boolean,
          default: false,
        },
      },
    ],
    cartTotal: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

//Export the model
module.exports = mongoose.model("Cart", cartSchema);
