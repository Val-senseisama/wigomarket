/**
 * @file twoFactorService.js
 * @description Two-factor sign-in with authenticator-app codes (TOTP,
 * RFC 6238: HMAC-SHA1, 30-second steps, 6 digits) and one-time recovery codes.
 * Node's crypto only — no extra dependency.
 *
 * Secrets are stored AES-256-GCM encrypted under TWO_FACTOR_KEY (or, if unset,
 * a key derived from JWT_SECRET). Recovery codes are stored as SHA-256 and
 * removed when used. An accepted code's step is remembered so the same code
 * cannot be used twice.
 *
 * Sign-in: password (or Google) first; when 2FA is on, the client gets a
 * short-lived challenge instead of tokens and trades it, with a code, at
 * POST /api/user/2fa/verify.
 */
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const ISSUER = "WigoMarket";
const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW = 1; // accept the previous and next step for clock drift
const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_TTL_SECONDS = 5 * 60;

// ── Base32 (RFC 4648), as authenticator apps expect ──────────────────────────

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const base32Encode = (buf) => {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
};

const base32Decode = (str) => {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

// ── TOTP ─────────────────────────────────────────────────────────────────────

const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

/** The code for one time step. */
const totp = (secretBase32, step) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac("sha1", base32Decode(secretBase32)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
};

const sameString = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * The step a code matches within the drift window, newer than `lastUsedStep`,
 * or null.
 */
const matchStep = (secretBase32, code, lastUsedStep = -1, now = Date.now()) => {
  const clean = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const current = stepAt(now);
  for (let step = current - WINDOW; step <= current + WINDOW; step += 1) {
    if (step <= lastUsedStep) continue;
    if (sameString(totp(secretBase32, step), clean)) return step;
  }
  return null;
};

// ── Encryption at rest ───────────────────────────────────────────────────────

const key = () =>
  crypto
    .createHash("sha256")
    .update(process.env.TWO_FACTOR_KEY || `${process.env.JWT_SECRET}:two-factor`)
    .digest();

const encrypt = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
};

const decrypt = (stored) => {
  const [iv, tag, data] = String(stored).split(".").map((p) => Buffer.from(p, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
};

// ── Secrets and recovery codes ───────────────────────────────────────────────

const newSecret = () => base32Encode(crypto.randomBytes(20));

const otpauthUrl = (secret, accountName) =>
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${accountName}`)}?secret=${secret}` +
  `&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;

const hashRecoveryCode = (code) =>
  crypto.createHash("sha256").update(String(code).toLowerCase().replace(/[^a-z0-9]/g, "")).digest("hex");

/** Fresh recovery codes: { plain (show once), hashed (store) }. */
const newRecoveryCodes = () => {
  const plain = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const hex = crypto.randomBytes(5).toString("hex");
    return `${hex.slice(0, 5)}-${hex.slice(5)}`;
  });
  return { plain, hashed: plain.map(hashRecoveryCode) };
};

// ── Checking a code for a user ───────────────────────────────────────────────

/**
 * Check an authenticator code or a recovery code for a user with 2FA on, and
 * record its use (the TOTP step, or the recovery code removed). Atomic per
 * use: a code accepted by a concurrent request is refused here.
 *
 * @param {Object} user - with twoFactor (load it with +twoFactor)
 * @param {{ code?: string, recoveryCode?: string }} input
 * @returns {Promise<{ ok: boolean, method?: "totp"|"recovery", remainingRecoveryCodes?: number }>}
 */
async function verifyForUser(user, { code, recoveryCode }) {
  const User = mongoose.model("User");
  const tf = user.twoFactor || {};
  if (!user.twoFactorEnabled || !tf.secret) return { ok: false };

  if (recoveryCode) {
    const hashed = hashRecoveryCode(recoveryCode);
    const res = await User.updateOne(
      { _id: user._id, "twoFactor.recoveryCodes": hashed },
      { $pull: { "twoFactor.recoveryCodes": hashed } },
    );
    if (res.modifiedCount !== 1) return { ok: false };
    return {
      ok: true,
      method: "recovery",
      remainingRecoveryCodes: Math.max(0, (tf.recoveryCodes?.length || 1) - 1),
    };
  }

  const step = matchStep(decrypt(tf.secret), code, tf.lastUsedStep ?? -1);
  if (step === null) return { ok: false };
  const res = await User.updateOne(
    {
      _id: user._id,
      $or: [{ "twoFactor.lastUsedStep": { $exists: false } }, { "twoFactor.lastUsedStep": { $lt: step } }],
    },
    { $set: { "twoFactor.lastUsedStep": step } },
  );
  return res.modifiedCount === 1 ? { ok: true, method: "totp" } : { ok: false };
}

// ── Sign-in challenge ────────────────────────────────────────────────────────

// Wrong codes allowed against one challenge before it is burned.
const CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * A short-lived token proving the first factor passed. Not an access token.
 * Its nonce is stored on the user, so only the latest challenge works, and
 * it stops working once used (consumeChallenge) or burned (failChallenge).
 */
const issueChallenge = async (userId) => {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + CHALLENGE_TTL_SECONDS;
  const nonce = crypto.randomBytes(16).toString("hex");
  await mongoose.model("User").updateOne(
    { _id: userId },
    { $set: { "twoFactor.challengeNonce": nonce, "twoFactor.challengeAttempts": 0 } },
  );
  return {
    challenge: jwt.sign({ id: String(userId), typ: "2fa_challenge", n: nonce, iat, exp }, process.env.JWT_SECRET),
    challengeExpiresAt: new Date(exp * 1000).toISOString(),
  };
};

/**
 * Decode a challenge's signature and expiry only; checkChallenge does the rest.
 * @returns {{id: string, nonce: string, iat: number}|null}
 */
const readChallenge = (challenge) => {
  try {
    const d = jwt.verify(String(challenge), process.env.JWT_SECRET);
    if (d.typ !== "2fa_challenge" || !mongoose.isValidObjectId(d.id) || typeof d.n !== "string") return null;
    return { id: d.id, nonce: d.n, iat: d.iat };
  } catch {
    return null;
  }
};

/**
 * Whether a decoded challenge is still live for this user: its nonce is the
 * current one and the password hasn't changed since it was issued.
 */
const checkChallenge = (user, decoded) =>
  Boolean(
    decoded &&
      user?.twoFactor?.challengeNonce &&
      user.twoFactor.challengeNonce === decoded.nonce &&
      !user.issuedBeforePasswordChange(decoded.iat),
  );

/** Use the challenge up. False if another request already did. */
const consumeChallenge = async (userId, nonce) => {
  const res = await mongoose.model("User").updateOne(
    { _id: userId, "twoFactor.challengeNonce": nonce },
    { $unset: { "twoFactor.challengeNonce": 1, "twoFactor.challengeAttempts": 1 } },
  );
  return res.modifiedCount === 1;
};

/** Count a wrong code; burn the challenge after CHALLENGE_MAX_ATTEMPTS. */
const failChallenge = async (userId, nonce) => {
  const User = mongoose.model("User");
  const after = await User.findOneAndUpdate(
    { _id: userId, "twoFactor.challengeNonce": nonce },
    { $inc: { "twoFactor.challengeAttempts": 1 } },
    { new: true, projection: { "twoFactor.challengeAttempts": 1 } },
  ).lean();
  if (after && after.twoFactor.challengeAttempts >= CHALLENGE_MAX_ATTEMPTS) {
    await User.updateOne(
      { _id: userId, "twoFactor.challengeNonce": nonce },
      { $unset: { "twoFactor.challengeNonce": 1, "twoFactor.challengeAttempts": 1 } },
    );
  }
};

/** The answer to a first factor when 2FA is on: no tokens, a challenge. */
const challengeResponse = async (user) => ({
  success: true,
  twoFactorRequired: true,
  message: "Enter the code from your authenticator app",
  ...(await issueChallenge(user._id)),
});

module.exports = {
  STEP_SECONDS,
  RECOVERY_CODE_COUNT,
  base32Encode,
  base32Decode,
  totp,
  stepAt,
  matchStep,
  encrypt,
  decrypt,
  newSecret,
  otpauthUrl,
  newRecoveryCodes,
  hashRecoveryCode,
  verifyForUser,
  CHALLENGE_MAX_ATTEMPTS,
  issueChallenge,
  readChallenge,
  checkChallenge,
  consumeChallenge,
  failChallenge,
  challengeResponse,
};
