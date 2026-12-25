import crypto from "node:crypto";
import { unauthenticated } from "../shopify.server";
import { parseReward, rewardIsLive } from "./reward";

// Unambiguous characters only (no 0/O, 1/I)
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randomPart = (n = 8) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join("");

const CREATE_DISCOUNT = `#graphql
  mutation CreateSurveyReward($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message code }
    }
  }`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * True when this order id belongs to the shop (the offline token can only see the shop's own orders).
 * Right after checkout the order can take a moment to appear in the Admin API, so a miss is retried.
 */
export async function orderBelongsToShop(shop, orderId) {
  if (!/^\d+$/.test(String(orderId))) return false;
  const delays = [0, 1500, 3000];
  for (const delay of delays) {
    if (delay) await wait(delay);
    try {
      const { admin } = await unauthenticated.admin(shop);
      const res = await admin.graphql(`#graphql
        query RewardOrder($id: ID!) { order(id: $id) { id } }`, { variables: { id: `gid://shopify/Order/${orderId}` } });
      const body = await res.json();
      if (body?.data?.order?.id) return true;
    } catch (error) {
      console.error("[reward] order check failed:", error.message);
    }
  }
  return false;
}

/**
 * Creates a single-use discount code for a finished survey.
 *  survey: the Survey row (reads survey.reward)
 *  customerId: numeric Shopify customer id to lock the code to (optional)
 * Returns the code, or null when the survey has no reward or Shopify refused.
 */
export async function createRewardCode({ shop, survey, customerId = null }) {
  const reward = parseReward(survey.reward);
  if (!rewardIsLive(reward)) return null;

  const { admin } = await unauthenticated.admin(shop);
  const now = new Date();
  const endsAt = new Date(now.getTime() + reward.days * 24 * 60 * 60 * 1000);
  const value = reward.type === "percentage"
    ? { percentage: reward.value / 100 }
    : { discountAmount: { amount: reward.value, appliesOnEachItem: false } };
  const customerSelection = customerId
    ? { customers: { add: [`gid://shopify/Customer/${customerId}`] } }
    : { all: true };

  // Retry on the (very unlikely) chance the random code already exists
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = `${reward.prefix ? `${reward.prefix}-` : ""}${randomPart()}`;
    try {
      const res = await admin.graphql(CREATE_DISCOUNT, {
        variables: {
          basicCodeDiscount: {
            title: `Survey reward: ${survey.title}`.slice(0, 255),
            code,
            startsAt: now.toISOString(),
            endsAt: endsAt.toISOString(),
            customerSelection,
            customerGets: { value, items: { all: true } },
            usageLimit: 1,
            appliesOncePerCustomer: true,
          },
        },
      });
      const body = await res.json();
      const errors = body?.data?.discountCodeBasicCreate?.userErrors ?? [];
      if (body?.data?.discountCodeBasicCreate?.codeDiscountNode?.id) return code;
      const duplicate = errors.some((e) => /taken|unique|already/i.test(e.message ?? ""));
      console.error("[reward] discount create refused:", JSON.stringify(errors.length ? errors : body?.errors));
      if (!duplicate) return null;
    } catch (error) {
      // Most often: the app is missing the write_discounts scope
      console.error("[reward] discount create failed:", error.message);
      return null;
    }
  }
  return null;
}
