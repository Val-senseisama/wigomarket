const express = require("express");
const {
  createOrder,
  getOrders,
  getOrderById,
  updateOrderStatus,
  confirmDelivery,
} = require("../controllers/order");
const {
  getAwaitingConfirmation,
  trackOrder,
  respondToDelivery,
  cancelOrder,
} = require("../controllers/order/buyerOrders");
const {
  getRefundable,
  createRefundRequest,
  listMyRefundRequests,
  getMyRefundRequest,
  escalateRefundRequest,
  withdrawRefundRequest,
} = require("../controllers/refund/buyer");
const { authMiddleware, isAdmin, requirePermission: can } = require("../middleware/authMiddleware");
const router = express.Router();

/**
 * @swagger
 * tags:
 *   - name: Orders
 *     description: Order management
 *   - name: Refunds
 *     description: Buyer → seller refund requests, with admin escalation
 */

/**
 * @swagger
 * /api/order/create:
 *   post:
 *     summary: Create an order (legacy — use POST /api/checkout/place-order)
 *     deprecated: true
 *     description: |
 *       Orders the cart lines the buyer selected with "Add Order"
 *       (`PATCH /api/user/cart/selection`) through the same code as
 *       `POST /api/checkout/place-order`, and removes only those lines from
 *       the cart. Records no customer details and does not start payment —
 *       call `POST /api/payment/initialize` for a card/bank order.
 *
 *       Refused when nothing is selected, a selected line cannot be bought,
 *       a shop is hidden/suspended, or a shop does not offer the chosen
 *       `deliveryMethod` (see PUT /api/store/settings).
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [paymentMethod, deliveryMethod, deliveryAddress]
 *             properties:
 *               paymentMethod: { type: string, enum: [cash, card, bank] }
 *               deliveryMethod:
 *                 type: string
 *                 enum: [delivery_agent, self_delivery]
 *                 description: delivery_agent = rider delivery, self_delivery = buyer pickup
 *               deliveryAddress: { type: string }
 *               deliveryLocation:
 *                 type: object
 *                 description: "{ lat, lng } or { placeId }"
 *               deliveryNotes: { type: string }
 *               clientSideId: { type: string, description: Idempotency key }
 *     responses:
 *       200:
 *         description: Order created (or the existing order for a repeated clientSideId)
 *       400:
 *         description: Invalid input, nothing selected, a selected line out of stock or unavailable, a shop not taking orders, or a shop that does not offer the chosen delivery method
 */
router.post("/create", authMiddleware, createOrder);

/**
 * @swagger
 * components:
 *   schemas:
 *     BuyerOrderItem:
 *       type: object
 *       properties:
 *         lineId: { type: string }
 *         productId: { type: string }
 *         title: { type: string, example: "One Life Graphic T-shirt" }
 *         image: { type: string, nullable: true, description: "The variant's image when it has one, else the product's" }
 *         variant:
 *           type: object
 *           nullable: true
 *           properties:
 *             options:
 *               type: array
 *               items: { type: object, properties: { name: { type: string }, value: { type: string } } }
 *               example: [{ name: Size, value: L }, { name: Color, value: Brown }]
 *             label: { type: string, example: "L | Brown" }
 *         count: { type: integer, example: 1 }
 *         unitPrice: { type: number, description: Price paid per unit (NGN), example: 250000 }
 *         lineTotal: { type: number, example: 250000 }
 *         store: { type: object, properties: { id: { type: string }, name: { type: string } } }
 *         isRated: { type: boolean, description: The buyer has reviewed this product }
 *         canRate:
 *           type: boolean
 *           description: Show "Rate Product" — delivered and not yet reviewed. Submit with POST /api/product/{productId}/reviews.
 *     BuyerOrder:
 *       type: object
 *       properties:
 *         id: { type: string }
 *         orderNumber: { type: string, example: "WM1201" }
 *         checkoutGroup:
 *           type: string
 *           nullable: true
 *           description: >
 *             Orders placed in one checkout share this — one order per shop,
 *             paid together. Group them in the UI if you like.
 *         placedAt: { type: string, format: date-time }
 *         status: { type: string, enum: [pending, confirmed, preparing, pickUpReady, inTransit, delivered, cancelled] }
 *         stage:
 *           type: string
 *           enum: [awaiting_payment, placed, processing, ready_for_pickup, awaiting_rider, on_delivery, delivered, cancelled]
 *         statusLabel: { type: string, example: "On Delivery", description: The status pill text }
 *         deliveryMethod: { type: string, enum: [delivery_agent, self_delivery] }
 *         deliveryMethodLabel: { type: string, example: "WiGo Rider" }
 *         paymentMethod: { type: string, enum: [online, cash] }
 *         paymentMethodLabel: { type: string, example: "Cash on Delivery" }
 *         paymentStatus: { type: string, example: "Unpaid" }
 *         isPaid: { type: boolean }
 *         canPay:
 *           type: boolean
 *           description: Unpaid online order — show "Make Payment" (POST /api/payment/initialize)
 *         payBy:
 *           type: string
 *           format: date-time
 *           nullable: true
 *           description: >
 *             For an unpaid online order, when it is cancelled if still unpaid and
 *             its items go back on sale. Payment can be started until 60 minutes
 *             after the order was placed; a checkout opened near that gets 30 more
 *             minutes. Null otherwise.
 *         canCancel:
 *           type: boolean
 *           description: >
 *             Show "Cancel order" (POST /api/order/{id}/cancel): the seller has not
 *             accepted it yet and it is unpaid or cash on delivery.
 *         expectedDelivery:
 *           type: object
 *           nullable: true
 *           description: '"Expected Delivery: 12 April – 14 April". Null once delivered or cancelled.'
 *           properties:
 *             from: { type: string, format: date-time }
 *             to: { type: string, format: date-time }
 *         deliveredAt: { type: string, format: date-time, nullable: true, description: '"Delivered On"' }
 *         customer:
 *           type: object
 *           nullable: true
 *           properties:
 *             firstName: { type: string }
 *             lastName: { type: string }
 *             phone: { type: string }
 *             additionalPhone: { type: string, nullable: true }
 *         deliveryAddress: { type: string }
 *         items:
 *           type: array
 *           items: { $ref: '#/components/schemas/BuyerOrderItem' }
 *         itemCount: { type: integer }
 *         totals:
 *           type: object
 *           properties:
 *             itemsTotal: { type: number }
 *             deliveryFee: { type: number }
 *             total: { type: number }
 *             currency: { type: string, example: NGN }
 *         canTrack: { type: boolean, description: Show "Track Order" (not delivered or cancelled) }
 *         awaitingYourConfirmation:
 *           type: boolean
 *           description: The rider marked it delivered and the buyer has not answered — show the sticky "Have you received your order?" prompt
 *         canConfirmReceipt:
 *           type: boolean
 *           description: '"Yes, order received" is still possible (also after a "Not yet")'
 * /api/order/my-orders:
 *   get:
 *     summary: Your Orders
 *     description: |
 *       The buyer's orders, newest first. Render one row per `items[]` entry
 *       (image, title, `variant.label`, `lineTotal`, `count`) with the order's
 *       `statusLabel`, `expectedDelivery` / `deliveredAt`, and "Track Order"
 *       (`canTrack`) or "Rate Product" (`items[].canRate`).
 *
 *       `awaitingConfirmation` lists every order behind the sticky
 *       "Have you received your order?" prompt (whatever page or filter is
 *       open) — show it while the array is non-empty and answer with
 *       `POST /api/order/{id}/delivery-response`.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [all, ongoing, delivered, cancelled], default: all }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10, maximum: 50 }
 *     responses:
 *       200:
 *         description: A page of orders
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     orders:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/BuyerOrder' }
 *                     awaitingConfirmation:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/BuyerOrder' }
 *                     pagination:
 *                       type: object
 *                       properties:
 *                         page: { type: integer }
 *                         limit: { type: integer }
 *                         total: { type: integer }
 *                         pages: { type: integer }
 *                     filter: { type: string }
 */
router.get("/my-orders", authMiddleware, getOrders);

/**
 * @swagger
 * /api/order/awaiting-confirmation:
 *   get:
 *     summary: Orders waiting for "Have you received your order?"
 *     description: |
 *       Orders the rider has marked delivered that the buyer has not answered,
 *       oldest first — the list for the sticky prompt (product images and
 *       names are in `items[]`). Also returned as `awaitingConfirmation` by
 *       `GET /api/order/my-orders`. After a "Not yet" an order leaves this list
 *       until the rider confirms delivery again.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Orders to confirm (empty array when none)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: array
 *                   items:
 *                     allOf:
 *                       - $ref: '#/components/schemas/BuyerOrder'
 *                       - type: object
 *                         properties:
 *                           riderConfirmedAt: { type: string, format: date-time }
 */
router.get("/awaiting-confirmation", authMiddleware, getAwaitingConfirmation);

// ── Refund requests (buyer) ─────────────────────────────────────────────────
// Declared before GET /:id so "refund-requests" is not taken for an order id.

/**
 * @swagger
 * /api/order/refund-requests:
 *   get:
 *     summary: The buyer's refund requests
 *     description: |
 *       Every refund request the logged-in buyer has made, newest first. Pass
 *       `orderId` to show the requests on one order's detail screen.
 *
 *       **How refunds work.** Money reaches the seller as soon as an order is
 *       paid, so the buyer asks the *seller* for a refund of that seller's
 *       items (`POST /api/order/{id}/refund-requests`). The seller has 3 days to
 *       approve or reject. If they reject — or don't answer in time — the buyer
 *       can escalate to WigoMarket, whose decision is final. Approved refunds go
 *       back to the card the buyer paid with.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: orderId
 *         schema: { type: string }
 *       - in: query
 *         name: status
 *         schema: { type: string }
 *         description: One or more comma-separated raw statuses (see RefundRequest.status)
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20, maximum: 100 }
 *     responses:
 *       200:
 *         description: Refund requests
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refunds:
 *                       type: array
 *                       items:
 *                         $ref: '#/components/schemas/RefundRequest'
 *                     pagination:
 *                       $ref: '#/components/schemas/RefundPagination'
 *       400:
 *         description: Invalid orderId or status
 *
 * components:
 *   schemas:
 *     RefundPagination:
 *       type: object
 *       properties:
 *         total: { type: integer }
 *         page: { type: integer }
 *         limit: { type: integer }
 *         pages: { type: integer }
 *     RefundRequest:
 *       type: object
 *       description: |
 *         A refund request for one seller's items in one order. Seller and admin
 *         views add `vendorAmount`/`platformAmount`; the admin view adds payout
 *         internals (`providerRefundId`, `lastError`, `shortfalls`, full `history`).
 *       properties:
 *         id: { type: string }
 *         orderId: { type: string }
 *         orderNumber: { type: string, nullable: true, example: "#WM1201" }
 *         store:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             name: { type: string, nullable: true }
 *         buyer:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             name: { type: string, nullable: true }
 *         items:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               productId: { type: string }
 *               line: { type: string, description: The order line refunded }
 *               options:
 *                 type: array
 *                 items: { type: object, properties: { name: { type: string }, value: { type: string } } }
 *               title: { type: string, example: "One Life Graphic T-shirt (L | Brown)" }
 *               quantity: { type: integer }
 *               unitPrice: { type: number, description: What the buyer paid per unit }
 *         amount: { type: number, description: Naira refunded to the buyer (what they paid for these items; delivery fee excluded) }
 *         vendorAmount: { type: number, description: "Seller/admin only: taken back from the seller's wallet" }
 *         platformAmount: { type: number, description: "Seller/admin only: platform margin returned" }
 *         currency: { type: string, example: NGN }
 *         reason:
 *           type: string
 *           enum: [damaged, wrong_item, missing_items, not_as_described, not_delivered, order_cancelled, other]
 *         reasonLabel: { type: string, example: Item arrived damaged }
 *         details: { type: string, nullable: true }
 *         status:
 *           type: string
 *           description: |
 *             Raw state. Decision: `requested` (awaiting seller), `rejected`
 *             (by seller; buyer may escalate), `escalated` (awaiting admin),
 *             `declined` (by admin; final), `withdrawn` (by buyer). Payout:
 *             `approved` → `processing` → `provider_succeeded` → `settled`,
 *             with `failed`/`needs_review` handled by admins. Buyers and
 *             sellers should render `statusLabel`.
 *           enum: [requested, rejected, escalated, declined, withdrawn, approved, processing, provider_succeeded, settled, failed, needs_review]
 *         statusLabel:
 *           type: string
 *           description: Display status for this viewer. Buyers and sellers see every payout state as "Refund in progress" until "Refunded".
 *           example: Awaiting seller
 *         respondBy: { type: string, format: date-time, description: Seller's deadline; after it the buyer may escalate }
 *         sellerResponse:
 *           type: object
 *           nullable: true
 *           properties:
 *             decision: { type: string, enum: [approved, rejected] }
 *             note: { type: string, nullable: true }
 *             at: { type: string, format: date-time }
 *         escalation:
 *           type: object
 *           nullable: true
 *           properties:
 *             note: { type: string, nullable: true }
 *             at: { type: string, format: date-time }
 *         adminDecision:
 *           type: object
 *           nullable: true
 *           properties:
 *             decision: { type: string, enum: [approved, declined] }
 *             note: { type: string, nullable: true }
 *             at: { type: string, format: date-time }
 *         approvedBy: { type: string, enum: [seller, admin], nullable: true }
 *         settledAt: { type: string, format: date-time, nullable: true, description: When the refund was sent and booked }
 *         allowedActions:
 *           type: array
 *           description: |
 *             What this viewer can do now — render one button per entry.
 *             Buyer: `escalate`, `withdraw`. Seller: `approve`, `reject`.
 *             Admin: `approve`, `decline`, `resolve_refunded`, `resolve_not_refunded`, `retry`.
 *           items: { type: string }
 *         history:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               status: { type: string }
 *               at: { type: string, format: date-time }
 *               note: { type: string, nullable: true }
 *               role: { type: string, nullable: true }
 *         createdAt: { type: string, format: date-time }
 *         updatedAt: { type: string, format: date-time }
 */
router.get("/refund-requests", authMiddleware, listMyRefundRequests);

/**
 * @swagger
 * /api/order/refund-requests/{requestId}:
 *   get:
 *     summary: One of the buyer's refund requests
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: requestId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The refund request
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       404:
 *         description: Not found, or not this buyer's
 */
router.get("/refund-requests/:requestId", authMiddleware, getMyRefundRequest);

/**
 * @swagger
 * /api/order/refund-requests/{requestId}/escalate:
 *   post:
 *     summary: Ask WigoMarket to review a refund request
 *     description: |
 *       Allowed when the seller rejected the request, or has not answered by
 *       `respondBy`. An admin then approves or declines; that decision is final.
 *       Shown as `escalate` in `allowedActions` when allowed.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: requestId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               note: { type: string, description: Why the buyer disagrees }
 *     responses:
 *       200:
 *         description: Escalated
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       404:
 *         description: Not found, or not this buyer's
 *       409:
 *         description: Not escalatable yet (seller still has time) or in a state that cannot be escalated
 */
router.post("/refund-requests/:requestId/escalate", authMiddleware, escalateRefundRequest);

/**
 * @swagger
 * /api/order/refund-requests/{requestId}/withdraw:
 *   post:
 *     summary: Withdraw a refund request
 *     description: Allowed until the request is approved or declined. Frees the buyer to make a new request for that seller.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: requestId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Withdrawn
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       404:
 *         description: Not found, or not this buyer's
 *       409:
 *         description: Already approved, declined, withdrawn or refunded
 */
router.post("/refund-requests/:requestId/withdraw", authMiddleware, withdrawRefundRequest);

/**
 * @swagger
 * /api/order/{id}/refundable:
 *   get:
 *     summary: What the buyer can still request a refund for, per seller
 *     description: |
 *       Backs the refund request form. For each seller in the order: their
 *       items with how many units were bought, already refunded (or in an open
 *       request), and still refundable; whether a request can be made now and,
 *       if not, why. Also returns the reason options.
 *
 *       Refunds can be requested for paid orders, at any stage, up to 7 days
 *       after delivery. One open request per seller per order at a time.
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Refundable items
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     orderId: { type: string }
 *                     eligible: { type: boolean, description: Whether the order can be refunded at all right now }
 *                     reason: { type: string, nullable: true, description: "Why not, when eligible is false" }
 *                     refundWindowDays: { type: integer, example: 7 }
 *                     reasons:
 *                       type: array
 *                       description: Options for the reason dropdown
 *                       items:
 *                         type: object
 *                         properties:
 *                           value: { type: string, example: damaged }
 *                           label: { type: string, example: Item arrived damaged }
 *                     stores:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           storeId: { type: string }
 *                           storeName: { type: string, nullable: true }
 *                           canRequest: { type: boolean }
 *                           reason: { type: string, nullable: true, description: Why canRequest is false }
 *                           openRequestId: { type: string, nullable: true }
 *                           items:
 *                             type: array
 *                             items:
 *                               type: object
 *                               description: One row per order line — a product bought in two sizes is two rows.
 *                               properties:
 *                                 lineId: { type: string, description: "Send as items[].lineId when requesting" }
 *                                 productId: { type: string }
 *                                 title: { type: string }
 *                                 variant: { type: string, nullable: true, example: "L | Brown" }
 *                                 options:
 *                                   type: array
 *                                   items: { type: object, properties: { name: { type: string }, value: { type: string } } }
 *                                 image: { type: string, nullable: true }
 *                                 unitPrice: { type: number, description: What the buyer paid per unit }
 *                                 purchased: { type: integer }
 *                                 refundedOrRequested: { type: integer }
 *                                 refundable: { type: integer }
 *       404:
 *         description: Order not found, or not this buyer's
 */
router.get("/:id/refundable", authMiddleware, getRefundable);

/**
 * @swagger
 * /api/order/{id}/refund-requests:
 *   post:
 *     summary: Request a refund from a seller
 *     description: |
 *       Asks one seller to refund some or all of their items in this order. The
 *       buyer gets back what they paid for those items (the delivery fee is not
 *       refunded), to the card they paid with, once the seller — or, on
 *       escalation, an admin — approves.
 *
 *       The seller is notified and has 3 days to respond (`respondBy`).
 *     tags: [Refunds]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *         description: Order id
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               storeId:
 *                 type: string
 *                 description: The seller to ask. Required when the order has items from more than one seller.
 *               items:
 *                 type: array
 *                 description: Which items and how many. Omit to request everything still refundable from this seller.
 *                 items:
 *                   type: object
 *                   required: [quantity]
 *                   properties:
 *                     lineId: { type: string, description: "From GET /api/order/{id}/refundable. Required when the product was bought in more than one option." }
 *                     productId: { type: string, description: Accepted instead of lineId when the product has a single line }
 *                     quantity: { type: integer, minimum: 1 }
 *               reason:
 *                 type: string
 *                 enum: [damaged, wrong_item, missing_items, not_as_described, not_delivered, order_cancelled, other]
 *               details:
 *                 type: string
 *                 maxLength: 2000
 *           example:
 *             storeId: "66fa0b1e9b1e8a0012ab2222"
 *             items: [{ lineId: "66fa0b1e9b1e8a0012ab3333", quantity: 1 }]
 *             reason: damaged
 *             details: "The pack was torn open when it arrived."
 *     responses:
 *       201:
 *         description: Request created; the seller has been notified
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     refund:
 *                       $ref: '#/components/schemas/RefundRequest'
 *       400:
 *         description: Invalid reason, storeId, product or quantity; or storeId missing on a multi-seller order
 *       404:
 *         description: Order not found, or not this buyer's
 *       409:
 *         description: Order not paid / already fully refunded / past the 7-day window, an open request already exists for this seller, or nothing left to refund
 */
router.post("/:id/refund-requests", authMiddleware, createRefundRequest);

/**
 * @swagger
 * /api/order/{id}:
 *   get:
 *     summary: Get order by ID
 *     description: >
 *       The raw order, for its buyer, its assigned rider, a seller with items
 *       in it, or an admin — anyone else gets 404. Buyer screens use
 *       GET /api/order/{id}/track.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         schema:
 *           type: string
 *         required: true
 *         description: Order ID
 *     responses:
 *       200:
 *         description: Order details
 *       404:
 *         description: Order not found
 */
router.get("/:id", authMiddleware, getOrderById);

/**
 * @swagger
 * /api/order/{id}/track:
 *   get:
 *     summary: Track Order
 *     description: |
 *       The Track Order screen: the order (items, seller, `expectedDelivery`)
 *       and its status timeline. Steps for a rider order: Order Placed →
 *       Order Confirmed → Out For Delivery → Delivered; for a pick-up order the
 *       third step is "Ready for Pick-up" and the last "Picked Up". A
 *       cancelled order ends with a "Cancelled" step. `rider` is set while a
 *       rider is collecting or delivering it. Only the buyer's own orders.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: The order with its timeline
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   allOf:
 *                     - $ref: '#/components/schemas/BuyerOrder'
 *                     - type: object
 *                       properties:
 *                         sellers:
 *                           type: array
 *                           items: { type: object, properties: { id: { type: string }, name: { type: string, example: "TrendyFoots NG" } } }
 *                         timeline:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               key: { type: string, enum: [placed, confirmed, out_for_delivery, ready, delivered, cancelled] }
 *                               title: { type: string, example: "Order Confirmed" }
 *                               description: { type: string, nullable: true, example: "Your order has been received. The seller has been notified and your payment is securely held." }
 *                               at: { type: string, format: date-time, nullable: true }
 *                               completed: { type: boolean, description: Ticked }
 *                               current: { type: boolean, description: The latest ticked step }
 *                         rider:
 *                           type: object
 *                           nullable: true
 *                           properties:
 *                             name: { type: string }
 *                             phone: { type: string }
 *                             image: { type: string, nullable: true }
 *                             vehicle: { type: string, nullable: true }
 *       404:
 *         description: Not found, or not the buyer's order
 */
router.get("/:id/track", authMiddleware, trackOrder);

/**
 * @swagger
 * /api/order/{id}/delivery-response:
 *   post:
 *     summary: Answer "Have you received your order?"
 *     description: |
 *       `received: true` ("Yes, Order Received") records the buyer's
 *       confirmation. With the rider's confirmation already in, the order
 *       becomes `delivered` and the rider's fee is released (`delivered: true`).
 *
 *       `received: false` ("Not Yet") records that the buyer has not got it,
 *       opens a support request (`supportReference`, visible under the buyer's
 *       support requests) and alerts the admins. The prompt goes away; it comes
 *       back only if the rider marks the order delivered again. The buyer can
 *       still answer `received: true` later (`canConfirmReceipt`).
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [received]
 *             properties:
 *               received: { type: boolean }
 *               note: { type: string, maxLength: 1000, description: "Optional; with received false" }
 *     responses:
 *       200:
 *         description: Answer recorded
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
 *                     received: { type: boolean }
 *                     delivered: { type: boolean }
 *                     supportReference: { type: string, example: "SR-7K2Q9XHD" }
 *                     order: { $ref: '#/components/schemas/BuyerOrder' }
 *       400:
 *         description: received missing
 *       404:
 *         description: Not the buyer's order
 *       409:
 *         description: Cancelled, already delivered, or ("Not yet") the rider has not marked it delivered
 */
router.post("/:id/delivery-response", authMiddleware, respondToDelivery);

/**
 * @swagger
 * /api/order/{id}/cancel:
 *   post:
 *     summary: Cancel my order
 *     description: >
 *       The buyer cancels an order the seller has not accepted yet (`canCancel`).
 *       Its items go back on sale. Only unpaid online orders and cash-on-delivery
 *       orders can be cancelled; a paid online order answers 409 `paid_use_refund`
 *       — request a refund instead (POST /api/order/{id}/refund-requests).
 *
 *       If a checkout was opened, the payment provider is asked first: when the
 *       payment went through after all, the order is marked paid and the answer
 *       is 409 `paid_use_refund` with the updated order in `data`.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string, maxLength: 500, description: "Optional; kept in the audit log" }
 *     responses:
 *       200:
 *         description: Cancelled
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: "Order cancelled" }
 *                 data: { $ref: '#/components/schemas/BuyerOrder' }
 *       400:
 *         description: Invalid order id
 *       404:
 *         description: Not the buyer's order
 *       409:
 *         description: >
 *           Not cancellable. `code` is `already_cancelled`, `already_accepted`
 *           (the seller has confirmed it), `paid_use_refund`, `busy` (a payment
 *           check is running — retry shortly), `payment_problem` or `not_cancellable`.
 *       502:
 *         description: The payment provider could not be asked whether the order was paid — retry shortly
 */
router.post("/:id/cancel", authMiddleware, cancelOrder);

/**
 * @swagger
 * /api/order/{id}/status:
 *   put:
 *     summary: Update order status (Admin override)
 *     description: |
 *       Admin override for the order state machine. Admins may perform any valid
 *       transition between canonical states; the same engine that enforces
 *       seller/rider rules validates the request. Cancellation restores stock and
 *       reconciles payment status, and the change is written atomically with an
 *       audit Transaction record.
 *
 *       Canonical states: `pending`, `confirmed`, `preparing`, `pickUpReady`,
 *       `inTransit`, `delivered`, `cancelled`.
 *
 *       This endpoint enforces role-based order status transitions. Sellers may
 *       only update orders through the allowed flow
 *       (`pending` → `confirmed` → `preparing` → `pickUpReady`); riders handle
 *       delivery-stage transitions. Direct or non-sequential status updates are
 *       rejected (HTTP 422).
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         schema:
 *           type: string
 *         required: true
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - status
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [pending, confirmed, preparing, pickUpReady, inTransit, delivered, cancelled]
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Status updated
 *       400:
 *         description: Missing or invalid status value
 *       422:
 *         description: Illegal transition
 */
router.put("/:id/status", authMiddleware, isAdmin, can("orders.manage"), updateOrderStatus);

/**
 * @swagger
 * /api/order/confirm-delivery:
 *   post:
 *     summary: Customer confirms delivery receipt (legacy)
 *     description: |
 *       Prefer `POST /api/order/{id}/delivery-response` with `received: true`.
 *
 *       Called by the customer when they physically receive their order.
 *       If the delivery agent has already confirmed on their end, the agent's
 *       earnings are credited immediately and both parties are notified by email (sent via background queue).
 *       If the agent has not yet confirmed, the customer's confirmation is recorded
 *       and earnings will be credited once the agent confirms.
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - orderId
 *             properties:
 *               orderId:
 *                 type: string
 *                 description: ID of the order being confirmed
 *     responses:
 *       200:
 *         description: Confirmation recorded
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 message:
 *                   type: string
 *                 data:
 *                   type: object
 *                   properties:
 *                     credited:
 *                       type: boolean
 *                     amount:
 *                       type: number
 *                     walletBalance:
 *                       type: number
 *                     reason:
 *                       type: string
 *       400:
 *         description: orderId missing, order already delivered, or order does not belong to user
 *       401:
 *         description: Unauthorized
 */
router.post("/confirm-delivery", authMiddleware, confirmDelivery);

module.exports = router;
