const express = require("express");
const router = express.Router();
const { generateSignature } = require("../controllers/uploadController");
const { authMiddleware } = require("../middleware/authMiddleware");
const rateLimit = require("express-rate-limit");

// Each signature is one upload; a real session needs a handful at a time.
const signatureLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  keyGenerator: (req) => `user:${req.user._id}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "rate_limited", message: "Too many uploads. Please try again later." },
});

/**
 * @swagger
 * /api/upload/signature:
 *   post:
 *     summary: Generate a Cloudinary signed-upload signature
 *     description: |
 *       Returns the credentials needed for the client to upload a file **directly** to
 *       Cloudinary without routing the binary through this server.
 *
 *       ### 3-step upload flow
 *
 *       **Step 1 — Get a signature (this endpoint)**
 *       ```
 *       POST /api/upload/signature
 *       { "folder": "products" }
 *       → { signature, cloudName, apiKey, uploadParams: { timestamp, folder, allowed_formats }, … }
 *       ```
 *
 *       **Step 2 — Upload straight to Cloudinary from the client**
 *
 *       Send **every** field of `uploadParams` exactly as returned, plus the file,
 *       `api_key` and `signature`. Leaving one out (e.g. `allowed_formats`) makes
 *       Cloudinary reject the signature.
 *       ```
 *       POST https://api.cloudinary.com/v1_1/<cloudName>/image/upload
 *       Content-Type: multipart/form-data
 *       file=<binary>
 *       api_key=<apiKey>
 *       signature=<signature>
 *       timestamp=<uploadParams.timestamp>
 *       folder=<uploadParams.folder>
 *       allowed_formats=<uploadParams.allowed_formats>
 *       → { secure_url, public_id, … }   ← Cloudinary response
 *       ```
 *
 *       **Step 3 — Send the resulting URL to the API**
 *       Pass `secure_url` from the Cloudinary response as the image/document field in
 *       the relevant endpoint (e.g. `storeImage`, `images[]`, `documents.driverLicense.image`).
 *
 *       ### Folders
 *       `folder` is required. Each folder accepts only some roles and file types.
 *
 *       | Folder | Used for | Who | Formats |
 *       |--------|----------|-----|---------|
 *       | `profiles` | User profile photos (`image` in profile update) | any signed-in user | jpg, jpeg, png, webp, heic |
 *       | `stores` | Store banner / logo (`storeImage`) | any signed-in user | images |
 *       | `store-nin` | Store owner NIN (`ownerNIN`) | any signed-in user | images, pdf |
 *       | `products` | Product images (`images[]`) | sellers | images |
 *       | `categories` | Category images (create-category / update-category) | admins (active role admin) | images |
 *       | `dispatch-documents` | Rider documents — driver's licence, vehicle registration, NIN | riders | images, pdf |
 *
 *       Rate limited to 100 signatures per hour per user (429).
 *     tags:
 *       - Upload
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [folder]
 *             properties:
 *               folder:
 *                 type: string
 *                 description: Target Cloudinary folder (see table above)
 *                 enum: [profiles, stores, store-nin, products, categories, dispatch-documents]
 *                 example: products
 *     responses:
 *       200:
 *         description: Signature generated — send every `uploadParams` field to Cloudinary with it
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               required: [signature, cloudName, apiKey, uploadParams]
 *               properties:
 *                 signature:
 *                   type: string
 *                   description: Signature over `uploadParams`
 *                   example: "a1b2c3d4e5f6..."
 *                 cloudName:
 *                   type: string
 *                   example: "my-cloud"
 *                 apiKey:
 *                   type: string
 *                   description: Cloudinary API key (public — safe to expose)
 *                   example: "123456789012345"
 *                 uploadParams:
 *                   type: object
 *                   description: The signed fields. Send all of them to Cloudinary unchanged.
 *                   properties:
 *                     timestamp:
 *                       type: integer
 *                       example: 1716825600
 *                     folder:
 *                       type: string
 *                       example: "products"
 *                     allowed_formats:
 *                       type: string
 *                       example: "jpg,jpeg,png,webp,heic"
 *                 timestamp:
 *                   type: integer
 *                   description: Same as uploadParams.timestamp
 *                 folder:
 *                   type: string
 *                   description: Same as uploadParams.folder
 *                 allowed_formats:
 *                   type: string
 *                   description: Same as uploadParams.allowed_formats
 *                 allowedFormats:
 *                   type: array
 *                   items:
 *                     type: string
 *                   description: The accepted formats, for the client's file picker
 *       400:
 *         description: Missing or unknown folder
 *       401:
 *         description: Unauthorised — valid bearer token required
 *       403:
 *         description: Your role cannot upload to this folder
 *       429:
 *         description: Too many signatures requested
 *       500:
 *         description: Failed to generate signature
 */
router.post("/signature", authMiddleware, signatureLimiter, generateSignature);

module.exports = router;
