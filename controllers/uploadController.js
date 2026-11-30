const cloudinary = require("cloudinary").v2;
const logger = require("../services/logger");

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const IMAGES = "jpg,jpeg,png,webp,heic";
const IMAGES_AND_PDF = `${IMAGES},pdf`;

const anyone = () => true;
const hasRole = (role) => (user) => (user.role || []).includes(role);
const isAdmin = (user) => hasRole("admin")(user) && user.activeRole === "admin";

/**
 * Where a signed upload may go, who may ask for it and what file types
 * Cloudinary will accept. `allowed_formats` is part of the signature, so a
 * client cannot drop it to upload something else.
 *
 * stores / store-nin are open to every signed-in user: opening a store is what
 * grants the seller role (POST /api/store/create).
 */
const FOLDERS = {
  profiles: { allowed: anyone, formats: IMAGES },
  stores: { allowed: anyone, formats: IMAGES },
  "store-nin": { allowed: anyone, formats: IMAGES_AND_PDF },
  products: { allowed: hasRole("seller"), formats: IMAGES },
  categories: { allowed: isAdmin, formats: IMAGES },
  "dispatch-documents": { allowed: hasRole("dispatch"), formats: IMAGES_AND_PDF },
};

/**
 * POST /api/upload/signature — sign a direct-to-Cloudinary upload.
 *
 * Body: { folder } — required, one of FOLDERS. The client must send every
 * field of `uploadParams` to Cloudinary unchanged, or the signature fails.
 */
const generateSignature = (req, res) => {
  const { folder } = req.body || {};
  const policy = typeof folder === "string" ? FOLDERS[folder] : undefined;

  if (!policy) {
    return res.status(400).json({
      success: false,
      message: `folder is required and must be one of: ${Object.keys(FOLDERS).join(", ")}`,
    });
  }
  if (!policy.allowed(req.user)) {
    return res.status(403).json({ success: false, message: `You cannot upload to "${folder}"` });
  }

  try {
    const uploadParams = {
      timestamp: Math.round(Date.now() / 1000),
      folder,
      allowed_formats: policy.formats,
    };
    const signature = cloudinary.utils.api_sign_request(uploadParams, process.env.CLOUDINARY_API_SECRET);

    res.status(200).json({
      ...uploadParams,
      allowedFormats: policy.formats.split(","),
      signature,
      cloudName: process.env.CLOUDINARY_CLOUD_NAME,
      apiKey: process.env.CLOUDINARY_API_KEY,
      uploadParams,
    });
  } catch (error) {
    logger.error("Error generating upload signature", { error: error.message, folder });
    res.status(500).json({ success: false, message: "Error generating signature" });
  }
};

module.exports = {
  generateSignature,
  UPLOAD_FOLDERS: FOLDERS,
};
