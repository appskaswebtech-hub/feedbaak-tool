// POST /flow/lifecycle — Shopify Flow trigger lifecycle callback.
// Flow calls this when a merchant turns on (or off) a workflow that uses the "Survey completed"
// trigger. The app stores the state and sends the trigger only to shops with an enabled workflow.
// Docs: https://shopify.dev/docs/apps/build/flow/track-lifecycle-events
// Configured in extensions/flow-lifecycle-callback/shopify.extension.toml (url = "/flow/lifecycle").

import crypto from "node:crypto";
import { applyFlowLifecycle } from "../utils/automation.server";

const SHOP_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

/** HMAC-SHA256 of the raw body with the app's client secret, base64, compared in constant time. */
function validHmac(rawBody, header) {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  if (!secret || !header) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(header));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const action = async ({ request }) => {
  if (request.method !== "POST") return new Response(null, { status: 405 });

  const rawBody = await request.text();
  if (!validHmac(rawBody, request.headers.get("x-shopify-hmac-sha256"))) {
    console.warn("[flow] lifecycle callback rejected: invalid HMAC");
    return new Response("Unauthorized", { status: 401 });
  }

  let body;
  try { body = JSON.parse(rawBody); } catch (_) { return new Response("Bad request", { status: 400 }); }

  const shop = String(body?.shopify_domain || "").toLowerCase();
  if (!SHOP_PATTERN.test(shop) || typeof body?.has_enabled_flow !== "boolean") {
    return new Response("Bad request", { status: 400 });
  }

  try {
    const changed = await applyFlowLifecycle({ shop, enabled: body.has_enabled_flow, timestamp: body.timestamp });
    console.log(`[flow] ${shop}: workflow ${body.has_enabled_flow ? "enabled" : "disabled"}${changed ? "" : " (older event ignored)"}`);
  } catch (error) {
    // Flow needs a 2xx within 5 seconds or the merchant can't turn the workflow on; answer 500 so
    // Flow reports the problem instead of the app silently missing the change.
    console.error("[flow] lifecycle callback failed:", error?.message || error);
    return new Response("Error", { status: 500 });
  }
  return new Response(null, { status: 200 });
};

export const loader = () => new Response(null, { status: 405 });
