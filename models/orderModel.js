const mongoose = require("mongoose"); // Erase if already required

// Declare the Schema of the Mongo model
var orderSchema = new mongoose.Schema(
  {
    // Human-friendly sequential order number (e.g. "WM1201") shown in dashboards.
    // Generated atomically at creation via utils/generateOrderNumber.
    orderNumber: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    // One checkout makes one order per shop; they share this id and are paid
    // with one charge (services/checkoutService, orderPaymentInit). Every
    // order holds the lines of exactly one store.
    checkoutGroup: {
      type: String,
      index: true,
    },
    products: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },
        count: {
          type: Number,
          required: true,
          min: 1, // Ensure count is at least 1
        },
        store: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Store",
        },
        // Unit prices (naira) captured when the order is placed, so later
        // product edits cannot change what this order cost or earned.
        // price = vendor price (what the store is paid); listedPrice = what the
        // customer paid. Absent on orders placed before snapshots existed —
        // readers fall back to the product (see services/commissionService).
        price: { type: Number },
        listedPrice: { type: Number },
        // The version bought, for a "variable" product: its id at order time
        // and its options ([{ name: "Size", value: "L" }]). The options are
        // what the seller packs, and what stock is returned to on a cancel —
        // a later variant edit can change the id but not the combination.
        variant: { type: mongoose.Schema.Types.ObjectId, default: null },
        options: [
          {
            name: { type: String },
            value: { type: String },
            _id: false,
          },
        ],
      },
    ],
    // Who receives the order, from the checkout's Customer Information step.
    // Riders and sellers contact this person, not necessarily the account
    // holder. Absent on orders placed through the legacy /api/order/create.
    customer: {
      firstName: { type: String, trim: true },
      lastName: { type: String, trim: true },
      phone: { type: String, trim: true },
      additionalPhone: { type: String, trim: true },
    },
    deliveryState: { type: String, trim: true },
    deliveryCity: { type: String, trim: true },
    paymentIntent: {},
    // Canonical lifecycle state. Transitions are enforced by
    // services/orderTransitionService via the utils/orderStatus state machine.
    orderStatus: {
      type: String,
      default: "pending",
      enum: [
        "pending",
        "confirmed",
        "preparing",
        "pickUpReady",
        "inTransit",
        "delivered",
        "cancelled",
      ],
    },
    // Append-only audit trail of lifecycle transitions, used to render the order
    // timeline. Written by orderTransitionService on every successful transition.
    statusHistory: [
      {
        status: { type: String },
        at: { type: Date, default: Date.now },
        role: { type: String }, // seller | rider | admin | system
        _id: false,
      },
    ],
    orderedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    dispatch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      dispatchCommission: {
        type: Number,
      },
    },
    deliveryMethod: {
      type: String,
      enum: ["self_delivery", "delivery_agent"],
      required: true,
    },
    deliveryAddress: {
      type: String,
      required: true,
    },
    // GeoJSON coordinates for map display & distance calculation
    deliveryLocation: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: {
        type: [Number], // [longitude, latitude]
        default: undefined,
      },
      formattedAddress: {
        type: String,
      },
    },
    deliveryStatus: {
      type: String,
      enum: [
        "pending_assignment",
        "assigned",
        "picked_up",
        "in_transit",
        "delivered",
        "failed",
      ],
      default: "pending_assignment",
    },
    deliveryAgent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    deliveryFee: {
      type: Number,
      default: 0,
    },
    estimatedDeliveryTime: {
      type: Date,
    },
    actualDeliveryTime: {
      type: Date,
    },
    deliveryNotes: {
      type: String,
    },
    deliveryMetadata: {
      distance: Number, // km
      estimatedTime: Number, // minutes
      calculatedAt: Date,
      storeAddress: String,
      fallback: Boolean, // true if dynamic calculation failed
      error: String, // error message if fallback used
      deliveredAt: Date, // when delivery was confirmed
      confirmedByAgent: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    },
    deliveryConfirmation: {
      agentConfirmed: { type: Boolean, default: false },
      agentConfirmedAt: Date,
      customerConfirmed: { type: Boolean, default: false },
      customerConfirmedAt: Date,
      // The buyer answered "Not yet" to "Have you received your order?" after
      // the rider marked it delivered. Opens a support request; the buyer can
      // still confirm later. The prompt comes back only if the rider confirms
      // again after this.
      customerDisputedAt: Date,
      customerDisputeNote: String,
      supportReference: String,
    },
    // Optimistic lock used by the pending-payment cron
    // Prevents duplicate wallet credits if two server instances race
    processingLock: {
      type: Boolean,
      default: false,
      index: true,
    },
    paymentStatus: {
      type: String,
      default: "Unpaid",
      // "Partially Refunded": some, not all, line items refunded
      // (services/orderRefundService).
      enum: [
        "Unpaid",
        "Pending",
        "Paid",
        "Partially Refunded",
        "Refunded",
        "Failed",
        "Not yet paid",
      ],
    },
    paymentMethod: {
      type: String,
      enum: ["cash", "card", "bank"],
    },
    // ID provided by the client (frontend) to prevent duplicate orders
    // from the same action (e.g. double-click)
    // The client's idempotency key, on the first order of its checkout group
    // only (it is unique); a retry returns the whole group.
    clientSideId: {
      type: String,
      index: true,
      sparse: true,
      unique: true,
    },
  },
  {
    timestamps: true,
  },
);

// Seller order lists (GET /api/store/orders, /orders/recent) filter by store
// and sort newest first.
orderSchema.index({ "products.store": 1, createdAt: -1 });

//Export the model
module.exports = mongoose.model("Order", orderSchema);
