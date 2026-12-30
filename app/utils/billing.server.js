// What the shop is really charged on Shopify, and the switch to a plan's lower price.
// Docs: https://shopify.dev/docs/api/admin-graphql/latest/objects/AppInstallation (allSubscriptions)
//       https://shopify.dev/docs/api/admin-graphql/latest/mutations/appSubscriptionCreate

import { PLANS } from "../config/plans";
import { normalizeSubscriptions, priceDropState } from "./billing";

const BILLING_QUERY = `#graphql
  query PlanBilling {
    currentAppInstallation {
      allSubscriptions(first: 10, reverse: true) {
        nodes {
          id
          name
          status
          createdAt
          currentPeriodEnd
          lineItems {
            plan {
              pricingDetails {
                __typename
                ... on AppRecurringPricing { price { amount currencyCode } }
              }
            }
          }
        }
      }
    }
  }`;

/** The shop's recent subscriptions, newest first; [] when Shopify can't be asked. */
export async function loadSubscriptions(admin) {
  try {
    const res = await admin.graphql(BILLING_QUERY);
    const body = await res.json();
    return normalizeSubscriptions(body?.data?.currentAppInstallation?.allSubscriptions?.nodes);
  } catch (error) {
    console.error("[billing] could not read subscriptions:", error?.message || error);
    return [];
  }
}

/** priceDropState for a shop, or null for Free plans and when Shopify can't be asked. */
export async function getPriceDrop(admin, planName) {
  if (!(PLANS[planName]?.price > 0)) return null;
  return priceDropState(await loadSubscriptions(admin), planName);
}

const CREATE_SUBSCRIPTION = `#graphql
  mutation AppSubscriptionCreate(
    $name: String!,
    $lineItems: [AppSubscriptionLineItemInput!]!,
    $returnUrl: URL!,
    $trialDays: Int,
    $test: Boolean,
    $replacementBehavior: AppSubscriptionReplacementBehavior
  ) {
    appSubscriptionCreate(
      name: $name,
      returnUrl: $returnUrl,
      lineItems: $lineItems,
      trialDays: $trialDays,
      test: $test,
      replacementBehavior: $replacementBehavior
    ) {
      userErrors { field message }
      appSubscription { id }
      confirmationUrl
    }
  }`;

/**
 * Creates a monthly subscription for a plan and returns { confirmationUrl } or { error }.
 *  replacementBehavior: "STANDARD" (Shopify's default) or "APPLY_ON_NEXT_BILLING_CYCLE"
 *  returnPath: app path Shopify sends the merchant back to after approving
 */
export async function createPlanSubscription({ admin, shop, planKey, test, replacementBehavior = "STANDARD", returnPath = "/app/billing-return" }) {
  const plan = PLANS[planKey];
  if (!plan || !(plan.price > 0)) return { error: `Invalid plan: "${planKey}"` };

  const response = await admin.graphql(CREATE_SUBSCRIPTION, {
    variables: {
      name: planKey,
      returnUrl: `https://${shop}/admin/apps/${process.env.SHOPIFY_API_KEY}${returnPath}`,
      trialDays: plan.trialDays ?? 0,
      test: Boolean(test),
      replacementBehavior,
      lineItems: [
        {
          plan: {
            appRecurringPricingDetails: {
              price: { amount: plan.price, currencyCode: "USD" },
              interval: "EVERY_30_DAYS",
            },
          },
        },
      ],
    },
  });
  const body = await response.json();
  const result = body?.data?.appSubscriptionCreate ?? {};
  if (result.userErrors?.length > 0) {
    console.error("[billing] userErrors:", result.userErrors);
    return { error: result.userErrors.map((e) => e.message).join(", ") };
  }
  if (body?.errors?.length) {
    console.error("[billing] errors:", body.errors);
    return { error: "Shopify could not create the charge. Please try again." };
  }
  if (!result.confirmationUrl) return { error: "No confirmation URL returned from Shopify." };
  return { confirmationUrl: result.confirmationUrl };
}

const CANCEL_SUBSCRIPTION = `#graphql
  mutation CancelScheduledSubscription($id: ID!) {
    appSubscriptionCancel(id: $id) {
      userErrors { field message }
      appSubscription { id status }
    }
  }`;

/**
 * After the merchant approves a different plan, cancel any approved charge for another plan that
 * was still waiting for its start date (a "switch to the new price" made earlier), so it can never
 * start on top of the plan just chosen. Never throws: the plan change itself already succeeded.
 */
export async function cancelScheduledOtherPlans(admin, keepPlanName) {
  const keep = String(keepPlanName || "").toLowerCase();
  const scheduled = (await loadSubscriptions(admin)).filter((sub) => sub.status === "ACCEPTED" && sub.name && sub.name !== keep);
  for (const sub of scheduled) {
    try {
      const res = await admin.graphql(CANCEL_SUBSCRIPTION, { variables: { id: sub.id } });
      const body = await res.json();
      const errors = body?.data?.appSubscriptionCancel?.userErrors ?? [];
      if (errors.length || body?.errors) console.error("[billing] could not cancel scheduled charge:", sub.id, errors.length ? errors : body.errors);
      else console.log(`[billing] cancelled scheduled ${sub.name} charge ${sub.id}`);
    } catch (error) {
      console.error("[billing] cancel scheduled charge error:", sub.id, error?.message || error);
    }
  }
  return scheduled.length;
}
