// Billing helpers without network access, shared by the server and the tests.
//
// Shopify never changes the price of a running app subscription by itself, and an app can't
// lower it either: the merchant has to approve a new charge. So when a plan gets cheaper, a
// merchant still billed the old price is offered the new one, starting at their next billing
// date (appSubscriptionCreate with replacementBehavior APPLY_ON_NEXT_BILLING_CYCLE). Until that
// date the old subscription keeps running, so nobody is charged twice.
// Docs: https://shopify.dev/docs/api/admin-graphql/latest/enums/AppSubscriptionReplacementBehavior

import { PLANS } from "../config/plans";

const CENT = 0.005; // compare money with half a cent of tolerance
const LIVE_STATUSES = ["ACTIVE", "ACCEPTED"]; // ACCEPTED: approved, starts at the next billing cycle

/** Subscriptions from currentAppInstallation.allSubscriptions, in a simple shape. */
export function normalizeSubscriptions(nodes) {
  return (Array.isArray(nodes) ? nodes : []).map((node) => {
    const recurring = (node?.lineItems ?? [])
      .map((item) => item?.plan?.pricingDetails)
      .find((details) => details?.__typename === "AppRecurringPricing");
    const amount = Number(recurring?.price?.amount);
    return {
      id: node?.id ?? null,
      name: String(node?.name ?? "").toLowerCase(),
      status: String(node?.status ?? "").toUpperCase(),
      amount: Number.isFinite(amount) ? amount : null,
      currency: recurring?.price?.currencyCode ?? null,
      createdAt: node?.createdAt ?? null,
      periodEnd: node?.currentPeriodEnd ?? null,
    };
  });
}

const byCreated = (a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""));

/**
 * Whether a paying shop can move to its plan's lower price.
 *  subscriptions: normalizeSubscriptions(...) output
 *  planName:      the shop's plan ("pro" | "advanced")
 * Returns null when there is nothing to show (Free, already on the current price, no USD
 * recurring charge), otherwise:
 *  { state: "available" | "scheduled", plan, oldPrice, newPrice, startsAt }
 * "scheduled" means the merchant already approved the new price and it starts at startsAt.
 */
export function priceDropState(subscriptions, planName) {
  const plan = PLANS[planName];
  if (!plan || !(plan.price > 0)) return null;

  const live = (subscriptions ?? []).filter((s) => s.name === planName && LIVE_STATUSES.includes(s.status) && s.amount !== null);
  // The charge running today is the oldest active one for this plan
  const billed = live.filter((s) => s.status === "ACTIVE").sort(byCreated)[0];
  if (!billed || billed.currency !== "USD") return null;
  if (billed.amount <= plan.price + CENT) return null;

  const scheduled = live.some((s) => s.id !== billed.id && s.currency === "USD" && s.amount <= plan.price + CENT);
  return {
    state: scheduled ? "scheduled" : "available",
    plan: planName,
    oldPrice: billed.amount,
    newPrice: plan.price,
    startsAt: billed.periodEnd,
  };
}

/** "January 29, 2027" in UTC, the same on the server and in the browser. "" when unknown. */
export function formatBillingDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
}
