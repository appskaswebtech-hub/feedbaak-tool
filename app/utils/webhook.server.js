import crypto from "node:crypto";

/**
 * Verifies a Shopify webhook with the app secret (HMAC-SHA256 of the raw body, base64), as described in
 * https://shopify.dev/docs/apps/build/webhooks/subscribe/https#step-2-validate-the-origin-of-your-webhook
 *
 * Why not authenticate.webhook(): after validating the HMAC it also loads the shop's offline session and,
 * with expiring offline tokens, tries to refresh an expired token. For a shop that has uninstalled the app
 * (app/uninstalled, shop/redact) that refresh fails, so the webhook would be answered with an error even
 * though it is genuine. These handlers only need the database, never the Admin API.
 *
 * Returns { topic, shop, payload, webhookId }. Throws a Response (401 bad signature, 400 malformed,
 * 405 wrong method) that the route can return as is.
 */
export async function verifyShopifyWebhook(request) {
  if (request.method !== "POST") {
    throw new Response(undefined, { status: 405, statusText: "Method not allowed" });
  }

  const secret = process.env.SHOPIFY_API_SECRET || "";
  const rawBody = await request.text();
  const received = request.headers.get("x-shopify-hmac-sha256") || "";

  if (!secret) {
    console.error("[webhook] SHOPIFY_API_SECRET is not set; cannot verify webhooks");
    throw new Response(undefined, { status: 500, statusText: "Internal Server Error" });
  }

  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (!received || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Response(undefined, { status: 401, statusText: "Unauthorized" });
  }

  const topic = (request.headers.get("x-shopify-topic") || "").trim().toLowerCase();
  const shop = (request.headers.get("x-shopify-shop-domain") || "").trim().toLowerCase();
  if (!topic || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)) {
    throw new Response(undefined, { status: 400, statusText: "Bad Request" });
  }

  let payload = {};
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch (_) {
    throw new Response(undefined, { status: 400, statusText: "Bad Request" });
  }

  return { topic, shop, payload, webhookId: request.headers.get("x-shopify-webhook-id") || null };
}
