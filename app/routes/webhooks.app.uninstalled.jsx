import db from "../db.server";
import { verifyShopifyWebhook } from "../utils/webhook.server";

// app/uninstalled: the shop's access tokens stop working, so its sessions are removed.
// Surveys and responses stay until shop/redact (48 hours later), so a quick reinstall loses nothing.
// Webhooks can arrive more than once and after the sessions are already gone: deleteMany is safe then.
export const action = async ({ request }) => {
  let shop = "";
  try {
    const webhook = await verifyShopifyWebhook(request);
    shop = webhook.shop;
    const { count } = await db.session.deleteMany({ where: { shop } });
    // The merchant's Klaviyo key is a credential: drop it as soon as the app is removed
    let integrations = 0;
    try {
      integrations = (await db.shopIntegration.deleteMany({ where: { shop } })).count;
    } catch (error) {
      console.error(`[webhook] app/uninstalled for ${shop}: could not delete integrations:`, error?.message || error);
    }
    console.log(`[webhook] ${webhook.topic} for ${shop}: removed ${count} session(s), ${integrations} integration(s)`);
    return new Response(null, { status: 200 });
  } catch (error) {
    if (error instanceof Response) {
      if (error.status === 401) console.warn("[webhook] rejected: invalid HMAC");
      return error;
    }
    console.error(`[webhook] app/uninstalled for ${shop || "unknown"} failed:`, error?.message || error);
    return new Response(null, { status: 500 });
  }
};
