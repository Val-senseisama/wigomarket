const express = require("express");
const rateLimit = require("express-rate-limit");
const { authMiddleware } = require("../middleware/authMiddleware");
const {
  getCheckout,
  quoteCheckout,
  placeOrder,
  saveCheckoutProfile,
  clearCheckoutProfile,
} = require("../controllers/checkoutController");

const router = express.Router();

// Each quote can be a billed Mapbox lookup.
const quoteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?._id || req.ip),
  message: { success: false, message: "Too many delivery quotes — try again in a minute" },
});

/**
 * @swagger
 * tags:
 *   - name: Checkout
 *     description: |
 *       Cart → Customer Information → Delivery & Payment → Summary → order.
 *
 *       1. In the cart, the buyer ticks lines with "Add Order"
 *          (`PATCH /api/user/cart/selection`). Only those lines are checked out.
 *       2. `GET /api/checkout` — prefill (saved profile), the Order Summary,
 *          delivery options (with the shops' pick-up addresses) and payment options.
 *       3. Customer Information "Continue": nothing to call; if "Save this
 *          information" is ticked, `PUT /api/checkout/profile`.
 *       4. Delivery Details: on choosing a method, `POST /api/checkout/quote`
 *          for the delivery fee and total.
 *       5. Summary → "Make Payment" / "Confirm Order":
 *          `POST /api/checkout/place-order` with everything. For `online` the
 *          response carries `payment.payment_url` — open it. For `cash` the
 *          order is placed and that is the end.
 *
 * components:
 *   schemas:
 *     CheckoutSummary:
 *       type: object
 *       description: The Order Summary panel, for the selected lines only.
 *       properties:
 *         lineCount: { type: integer }
 *         itemCount: { type: integer, description: Units across selected lines }
 *         subtotal: { type: number, description: 'At the "was" price where a product has one (else the price) × count', example: 250000 }
 *         discount: { type: number, description: What the slashed prices save. 0 = none (render "---"), example: 0 }
 *         deliveryFee: { type: number, nullable: true, description: Null until a delivery method is quoted (render "---"), example: 2500 }
 *         total: { type: number, description: subtotal − discount + deliveryFee, example: 252500 }
 *         currency: { type: string, example: NGN }
 *     CheckoutPaymentOption:
 *       type: object
 *       properties:
 *         method: { type: string, enum: [online, cash] }
 *         label: { type: string, example: "Pay online" }
 *         provider: { type: string, description: online only — the payment provider whose page opens, example: monnify }
 *         available: { type: boolean }
 *         reason: { type: string, nullable: true, example: "Orders above ₦500,000 must be paid online" }
 *     CheckoutProfile:
 *       type: object
 *       description: Saved checkout details, falling back to the account's name, phone, state and city.
 *       properties:
 *         saved: { type: boolean, description: True when the buyer saved details before }
 *         firstName: { type: string, nullable: true }
 *         lastName: { type: string, nullable: true }
 *         phone: { type: string, nullable: true }
 *         additionalPhone: { type: string, nullable: true }
 *         address: { type: string, nullable: true }
 *         state: { type: string, nullable: true }
 *         city: { type: string, nullable: true }
 *         location: { type: object, nullable: true, properties: { lat: { type: number }, lng: { type: number } } }
 *         deliveryMethod: { type: string, nullable: true, enum: [delivery_agent, self_delivery] }
 *         paymentMethod: { type: string, nullable: true, enum: [online, cash] }
 *     CheckoutForm:
 *       type: object
 *       properties:
 *         customer:
 *           type: object
 *           properties:
 *             firstName: { type: string, maxLength: 50, example: Rosaline }
 *             lastName: { type: string, maxLength: 50, example: Uche }
 *             phone: { type: string, example: "08123000000" }
 *             additionalPhone: { type: string }
 *         address: { type: string, maxLength: 300, example: "11, New Rosaline Lane, Off Nova Road" }
 *         state: { type: string, example: Edo }
 *         city: { type: string, example: Benin City }
 *         location:
 *           type: object
 *           description: Optional — { lat, lng } from a map pin, or { placeId } from GET /api/maps autocomplete. Makes the rider fee exact; without it the address text is geocoded.
 *         deliveryMethod: { type: string, enum: [delivery_agent, self_delivery], description: "delivery_agent = WiGo Rider to the address; self_delivery = buyer collects from the shop" }
 *         paymentMethod: { type: string, enum: [online, cash] }
 *         deliveryNotes: { type: string, maxLength: 500 }
 */

/**
 * @swagger
 * /api/checkout:
 *   get:
 *     summary: Start checkout
 *     description: |
 *       Everything the three checkout screens need before the buyer types:
 *       the saved `profile` (to prefill Customer Information and the last
 *       delivery/payment choice), the selected cart lines, the Order Summary
 *       (delivery fee null until quoted), and the options.
 *
 *       Delivery options: `delivery_agent` (WiGo Rider) delivers to the
 *       address from Customer Information — there is no separate pick-up
 *       location to enter. `self_delivery` means collecting from the seller's
 *       shop: show its `pickupPoints` (one per shop in the order) read-only.
 *       An option is `available: false` when a shop in the order does not
 *       offer it.
 *     tags: [Checkout]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Checkout state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     profile: { $ref: '#/components/schemas/CheckoutProfile' }
 *                     items:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           lineId: { type: string }
 *                           productId: { type: string }
 *                           title: { type: string }
 *                           image: { type: string, nullable: true }
 *                           variant: { type: string, nullable: true, example: "L | Brown" }
 *                           count: { type: integer }
 *                           unitPrice: { type: number }
 *                           lineTotal: { type: number }
 *                           available: { type: boolean }
 *                           issueMessage: { type: string, nullable: true }
 *                           store: { type: object, properties: { id: { type: string }, name: { type: string } } }
 *                     summary: { $ref: '#/components/schemas/CheckoutSummary' }
 *                     canPlaceOrder: { type: boolean, description: At least one line selected and all selected lines buyable }
 *                     deliveryOptions:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           method: { type: string, enum: [delivery_agent, self_delivery] }
 *                           label: { type: string, example: "WiGo Rider" }
 *                           available: { type: boolean }
 *                           reason: { type: string, nullable: true }
 *                           fee: { type: number, nullable: true, description: 0 for pick-up; null for rider until quoted }
 *                           estimate: { type: object, properties: { from: { type: string, format: date-time }, to: { type: string, format: date-time } } }
 *                           pickupPoints:
 *                             type: array
 *                             description: self_delivery only — where to collect
 *                             items:
 *                               type: object
 *                               properties:
 *                                 storeId: { type: string }
 *                                 name: { type: string }
 *                                 address: { type: string, nullable: true }
 *                                 mobile: { type: string, nullable: true }
 *                                 location: { type: object, nullable: true, properties: { lat: { type: number }, lng: { type: number } } }
 *                     paymentOptions:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/CheckoutPaymentOption' }
 */
router.get("/", authMiddleware, getCheckout);

/**
 * @swagger
 * /api/checkout/quote:
 *   post:
 *     summary: Price a delivery method
 *     description: |
 *       Delivery fee and totals for the selected lines with the chosen method
 *       — call when the buyer picks a delivery option (and again if the
 *       address changes). Pick-up is free.
 *
 *       Items from several shops become one order per shop, each with its own
 *       rider: a rider fee is by distance from each shop, listed per shop in
 *       `shipments`, and `summary.deliveryFee` is their sum. If maps are
 *       unavailable a flat fee is used for that shop and `deliveryFeeIsEstimate`
 *       is true. Fees are recomputed when the order is placed. Limited to 30
 *       calls a minute.
 *     tags: [Checkout]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [deliveryMethod]
 *             properties:
 *               deliveryMethod: { type: string, enum: [delivery_agent, self_delivery] }
 *               address: { type: string, description: Required for delivery_agent unless location is sent }
 *               state: { type: string }
 *               city: { type: string }
 *               location: { type: object, description: "{ lat, lng } or { placeId }" }
 *     responses:
 *       200:
 *         description: The priced summary
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     deliveryMethod: { type: string }
 *                     summary: { $ref: '#/components/schemas/CheckoutSummary' }
 *                     shipments:
 *                       type: array
 *                       description: One per shop — each becomes its own order.
 *                       items:
 *                         type: object
 *                         properties:
 *                           store: { type: object, properties: { id: { type: string }, name: { type: string } } }
 *                           itemCount: { type: integer, example: 2 }
 *                           itemsTotal: { type: number, example: 2000 }
 *                           deliveryFee: { type: number, example: 500 }
 *                           deliveryFeeIsEstimate: { type: boolean }
 *                           total: { type: number, example: 2500 }
 *                     deliveryFeeIsEstimate: { type: boolean, description: true when any shop's fee is the flat fallback }
 *                     estimate: { type: object, properties: { from: { type: string, format: date-time }, to: { type: string, format: date-time } } }
 *                     paymentOptions:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/CheckoutPaymentOption' }
 *       400:
 *         description: "Invalid input; nothing selected (code nothing_selected); a selected line that cannot be bought (code = its issue, e.g. out_of_stock); a shop not taking orders or not offering the method; or the address is beyond the maximum delivery distance (code too_far)"
 */
router.post("/quote", authMiddleware, quoteLimiter, quoteCheckout);

/**
 * @swagger
 * /api/checkout/place-order:
 *   post:
 *     summary: Place the order ("Make Payment" / "Confirm Order")
 *     description: |
 *       One call with the whole checkout. Orders the selected cart lines at
 *       current prices (the chosen variant's price for products with
 *       versions), takes the stock, removes just those lines from the cart,
 *       and records the customer details on the order — riders and sellers
 *       contact that phone number.
 *
 *       **One order per shop.** Lines from several shops become several
 *       orders (`data.orders`), sharing `checkoutGroup`. Each has its own
 *       seller, status, rider and delivery fee, and is cancelled, tracked and
 *       refunded on its own. `data.order` is the first of them, for clients
 *       that show one; `data.totals` covers the whole checkout.
 *
 *       `paymentMethod: online` — the order is created unpaid and the
 *       provider's hosted payment page is opened: send the buyer to
 *       `data.payment.payment_url` — one payment for every order of the
 *       checkout (`payment.amount` is the total). Payment is confirmed by webhook; the buyer
 *       lands on `${FRONTEND_URL}/payment/callback?orderId=…`, where the app
 *       calls `GET /api/payment/status/{orderId}`. If the page could not be
 *       opened (`payment.status: failed_to_start`) the order still exists;
 *       retry with `POST /api/payment/initialize { orderId }` (also the
 *       "Make Payment" button on an unpaid order, `canPay`).
 *
 *       `paymentMethod: cash` — the order is placed; `payment` is null. Not
 *       available when disabled or above the configured cash limit
 *       (`paymentOptions[].available`).
 *
 *       Send a `clientSideId` (e.g. a UUID made when the Summary screen opens)
 *       so a double tap or retry returns the same orders (200) instead of new
 *       ones.
 *     tags: [Checkout]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/CheckoutForm'
 *               - type: object
 *                 required: [customer, address, state, city, deliveryMethod, paymentMethod]
 *                 properties:
 *                   clientSideId: { type: string, maxLength: 100 }
 *     responses:
 *       201:
 *         description: Order placed
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data:
 *                   type: object
 *                   properties:
 *                     orders:
 *                       type: array
 *                       description: One order per shop
 *                       items: { $ref: '#/components/schemas/BuyerOrder' }
 *                     order: { $ref: '#/components/schemas/BuyerOrder' }
 *                     checkoutGroup: { type: string, example: "chk-3k9x2lq1" }
 *                     totals:
 *                       type: object
 *                       properties:
 *                         deliveryFee: { type: number, example: 1300 }
 *                         total: { type: number, example: 6300 }
 *                         currency: { type: string, example: "NGN" }
 *                     payment:
 *                       type: object
 *                       nullable: true
 *                       properties:
 *                         status: { type: string, enum: [started, failed_to_start] }
 *                         payment_url: { type: string }
 *                         reference: { type: string }
 *                         provider: { type: string }
 *                         amount: { type: number, description: Total for every order it pays }
 *                         orderIds: { type: array, items: { type: string } }
 *                         message: { type: string }
 *                     nextStep: { type: string, enum: [redirect_to_payment, retry_payment, done] }
 *       200:
 *         description: Repeated clientSideId — the order placed the first time
 *       400:
 *         description: "Invalid form (errors lists each problem); nothing selected; cash not available (code cash_unavailable); a selected line out of stock or unavailable (code = its issue — reload the cart); a shop not taking orders or not offering the delivery method; or too far (code too_far)"
 */
router.post("/place-order", authMiddleware, placeOrder);

/**
 * @swagger
 * /api/checkout/profile:
 *   put:
 *     summary: Save checkout details for next time
 *     description: |
 *       "Save this information for next time". Merges the fields sent into the
 *       saved profile — call from Customer Information's Continue (customer
 *       and address) and from Delivery Details (deliveryMethod,
 *       paymentMethod). Every field is optional. Returned by GET /api/checkout.
 *     tags: [Checkout]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CheckoutForm' }
 *     responses:
 *       200:
 *         description: The saved profile
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data: { $ref: '#/components/schemas/CheckoutProfile' }
 *       400:
 *         description: Invalid field
 *   delete:
 *     summary: Forget saved checkout details
 *     tags: [Checkout]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Removed
 */
router.put("/profile", authMiddleware, saveCheckoutProfile);
router.delete("/profile", authMiddleware, clearCheckoutProfile);

module.exports = router;
