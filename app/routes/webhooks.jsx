import db from "../db.server";
import { verifyShopifyWebhook } from "../utils/webhook.server";
import {
  handleCustomerDataRequest,
  handleCustomerRedact,
  handleShopRedact,
} from "../utils/compliance.server";

// Mandatory compliance webhooks (customers/data_request, customers/redact, shop/redact).
// The payload holds customer data, so only the topic, the shop and counts are logged.
export const action = async ({ request }) => {
  let topic = "";
  let shop = "";
  try {
    const webhook = await verifyShopifyWebhook(request);
    topic = webhook.topic;
    shop = webhook.shop;

    let result;
    switch (topic) {
      case "customers/data_request":
        result = await handleCustomerDataRequest(db, shop, webhook.payload);
        break;
      case "customers/redact":
        result = await handleCustomerRedact(db, shop, webhook.payload);
        break;
      case "shop/redact":
        result = await handleShopRedact(db, shop);
        break;
      default:
        result = { ignored: true };
    }

    console.log(`[webhook] ${topic} for ${shop}:`, result);
    return new Response(null, { status: 200 });
  } catch (error) {
    // A thrown Response is the verification result (401 bad signature, 400 malformed, 405 method).
    if (error instanceof Response) {
      if (error.status === 401) console.warn("[webhook] rejected: invalid HMAC");
      return error;
    }
    // Anything else is our own failure: answer 500 so Shopify retries the delivery.
    console.error(`[webhook] ${topic || "unknown"} for ${shop || "unknown"} failed:`, error?.message || error);
    return new Response(null, { status: 500 });
  }
};
