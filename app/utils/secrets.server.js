import crypto from "node:crypto";

// Encrypts third-party credentials (the merchant's Klaviyo private API key) before they go into the DB.
// AES-256-GCM with a key derived (HKDF-SHA256) from SHOPIFY_API_SECRET, so no extra env variable is needed.
// If the app secret is ever rotated, stored keys can no longer be read: decryptSecret returns null and the
// merchant is asked to connect again.

const VERSION = "v1";

function encryptionKey() {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  if (!secret) throw new Error("SHOPIFY_API_SECRET is not set");
  return Buffer.from(crypto.hkdfSync("sha256", secret, "feedback-tool", "integration-secrets-v1", 32));
}

/** "v1:<iv>:<tag>:<ciphertext>" (base64 parts) */
export function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), data.toString("base64")].join(":");
}

/** The plain text, or null when the value is missing, tampered with or was encrypted with another secret. */
export function decryptSecret(stored) {
  try {
    const [version, iv, tag, data] = String(stored ?? "").split(":");
    if (version !== VERSION || !iv || !tag || !data) return null;
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch (_) {
    return null;
  }
}
