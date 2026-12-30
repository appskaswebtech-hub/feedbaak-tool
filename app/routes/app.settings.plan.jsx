// app/routes/app.billing.jsx

import { json, redirect }    from "@remix-run/node";
import { useLoaderData, useActionData, useNavigation, useSubmit } from "@remix-run/react";
import { useState, useEffect } from "react";
import { bool } from "../components/polaris";
import { authenticate }      from "../shopify.server";
import { PLANS, PLAN_KEYS, PLAN_FEATURES, AI_PLAN_FEATURES } from "../config/plans";
import { aiReady } from "../utils/ai.server";
import {
  getShopPlanFromDB,
  updateShopPlan,
} from "../utils/planUtils";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";

// ─── UI Plan definitions ───────────────────────────────────────
// The cards list PLAN_FEATURES from app/config/plans.js: the same file the limits come from.
const PLANS_UI = [
  { key: "free",     popular: false },
  { key: "pro",      popular: true  },
  { key: "advanced", popular: false },
].map((ui) => ({ ...ui, ...PLANS[ui.key], features: PLAN_FEATURES[ui.key] }));

// The app's paid subscriptions that are still running on Shopify.
async function activePlanSubscriptions(admin) {
  const res = await admin.graphql(`#graphql
    query ActivePlanSubscriptions {
      currentAppInstallation { activeSubscriptions { id name status } }
    }`);
  const body = await res.json();
  const subs = body?.data?.currentAppInstallation?.activeSubscriptions ?? [];
  return subs.filter((s) => s.status === "ACTIVE" && PLAN_KEYS.includes(String(s.name).toLowerCase()));
}

// Development stores can't pay, so their subscriptions are test charges. Real stores: never.
async function isDevelopmentStore(admin) {
  try {
    const res = await admin.graphql(`#graphql
      query ShopPlanKind { shop { plan { partnerDevelopment } } }`);
    const body = await res.json();
    return body?.data?.shop?.plan?.partnerDevelopment === true;
  } catch (_) {
    return false;
  }
}

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const plan = await getShopPlanFromDB(session.shop);
  // AI lines are listed only when the server has an AI provider, so the cards stay true
  return json({ currentPlan: plan.name, aiAvailable: aiReady() });
};

// ─── ACTION ───────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop     = session.shop;
  const formData = await request.formData();
  const planKey  = formData.get("plan");
  const returnLang = formData.get("returnLang") || "default";

  if (planKey === "free") {
    // Moving to Free must also stop the paid subscription on Shopify, or the merchant keeps
    // being charged. If Shopify refuses, nothing changes here and the merchant sees why.
    try {
      for (const sub of await activePlanSubscriptions(admin)) {
        const res = await admin.graphql(`#graphql
          mutation CancelPlanSubscription($id: ID!) {
            appSubscriptionCancel(id: $id) {
              userErrors { field message }
              appSubscription { id status }
            }
          }`, { variables: { id: sub.id } });
        const body = await res.json();
        const errors = body?.data?.appSubscriptionCancel?.userErrors ?? [];
        if (errors.length > 0 || body?.errors) {
          console.error("[app.billing] cancel failed:", errors.length ? errors : body.errors);
          return json({ error: "Shopify could not cancel the current plan. Please try again." }, { status: 400 });
        }
        console.log(`[app.billing] cancelled ${sub.name} subscription for ${shop}`);
      }
    } catch (err) {
      console.error("[app.billing] cancel error:", err);
      return json({ error: "Shopify could not cancel the current plan. Please try again." }, { status: 500 });
    }
    await updateShopPlan(shop, "free", null);
    const redirectUrl = returnLang !== "default" ? `/app?lang=${returnLang}` : "/app";
    return redirect(redirectUrl);
  }

  if (!PLAN_KEYS.includes(planKey)) {
    return json({ error: `Invalid plan: "${planKey}"` }, { status: 400 });
  }

  const selectedPlan = PLANS[planKey];
  const testCharge = await isDevelopmentStore(admin);

  try {
    const response = await admin.graphql(
      `#graphql
      mutation AppSubscriptionCreate(
        $name:      String!,
        $lineItems: [AppSubscriptionLineItemInput!]!,
        $returnUrl: URL!,
        $trialDays: Int,
        $test:      Boolean
      ) {
        appSubscriptionCreate(
          name:      $name,
          returnUrl: $returnUrl,
          lineItems: $lineItems,
          trialDays: $trialDays,
          test:      $test
        ) {
          userErrors {
            field
            message
          }
          appSubscription {
            id
          }
          confirmationUrl
        }
      }`,
      {
        variables: {
          name: planKey,
          returnUrl: `https://${shop}/admin/apps/${process.env.SHOPIFY_API_KEY}/app/billing-return`,
          trialDays: 0,
          test:      testCharge,
          lineItems: [
            {
              plan: {
                appRecurringPricingDetails: {
                  price: {
                    amount:       selectedPlan.price,
                    currencyCode: "USD",
                  },
                  interval: "EVERY_30_DAYS",
                },
              },
            },
          ],
        },
      }
    );

    const responseData = await response.json();
    const { confirmationUrl, userErrors } =
      responseData.data?.appSubscriptionCreate ?? {};

    if (userErrors?.length > 0) {
      console.error("[app.billing] userErrors:", userErrors);
      return json(
        { error: userErrors.map((e) => e.message).join(", ") },
        { status: 400 }
      );
    }

    if (!confirmationUrl) {
      return json(
        { error: "No confirmation URL returned from Shopify." },
        { status: 500 }
      );
    }

    return json({ confirmationUrl });

  } catch (err) {
    console.error("[app.billing] action error:", err);
    return json(
      { error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
};

// ─── COMPONENT ──────────────────────────────────────────────────
export default function BillingPage() {
  const { currentPlan, aiAvailable } = useLoaderData();
  const actionData = useActionData();
  const navigation = useNavigation();
  const submit = useSubmit();
  const [submittingPlan, setSubmittingPlan] = useState(null);
  const uiLanguage = "default";
  const t = getT(LANG_KEY_TO_ISO[uiLanguage] ?? "en");
  const isSubmitting = navigation.state === "submitting";

  useEffect(() => {
    if (actionData?.confirmationUrl) {
      window.open(actionData.confirmationUrl, "_top");
    }
  }, [actionData]);

  // Same fields the old <Form> posted: plan + returnLang
  const choosePlan = (planKey) => {
    setSubmittingPlan(planKey);
    submit({ plan: planKey, returnLang: uiLanguage }, { method: "post" });
  };

  const currentLabel = PLANS[currentPlan]?.label ?? String(currentPlan || "free");
  // The hint under the current plan depends on what is still left to unlock.
  // AI insights are mentioned only when the server has AI set up
  const planHintKey =
    currentPlan === "advanced"
      ? "billing_top_plan_hint"
      : currentPlan === "pro"
        ? (aiAvailable ? "billing_upgrade_hint_pro_ai" : "billing_upgrade_hint_pro")
        : (aiAvailable ? "billing_upgrade_hint_ai" : "billing_upgrade_hint");

  return (
    <s-page heading="Plans">
      <s-link slot="breadcrumb-actions" href="/app/settings">Settings</s-link>
      {actionData?.error && (
        <s-banner tone="critical" heading={t("billing_error")}>{actionData.error}</s-banner>
      )}
      {actionData?.confirmationUrl && (
        <s-banner tone="info" heading={t("billing_redirecting")}>{t("billing_redirect_wait")}</s-banner>
      )}

      <s-section>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          <s-icon type="info" tone="info" />
          <s-text type="strong">{t("billing_current_plan", { plan: currentLabel })}</s-text>
        </s-stack>
        <s-paragraph color="subdued">{t(planHintKey)}</s-paragraph>
      </s-section>

      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size > 760px) 1fr 1fr 1fr, 1fr" gap="base">
          {PLANS_UI.map((plan) => {
            const isCurrent = currentPlan === plan.key;
            const busy = isSubmitting && submittingPlan === plan.key;
            return (
              <s-box key={plan.key} padding="base" background="base" borderRadius="large" border="base">
                <s-stack gap="base">
                  <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                    <s-heading>{plan.label}</s-heading>
                    {isCurrent ? (
                      <s-badge tone="success">{t("billing_current")}</s-badge>
                    ) : plan.popular ? (
                      <s-badge tone="info">{t("billing_most_popular")}</s-badge>
                    ) : null}
                  </s-stack>

                  <s-stack gap="small-300">
                    <s-heading>{plan.price === 0 ? t("billing_free") : `$${plan.price} USD`}</s-heading>
                    <s-text color="subdued">{plan.price > 0 ? t("billing_per_month") : "No charge"}</s-text>
                  </s-stack>

                  <s-divider />

                  <s-stack gap="small-200">
                    <s-text type="strong">{t("billing_included")}</s-text>
                    {[...plan.features, ...(aiAvailable ? AI_PLAN_FEATURES[plan.key] ?? [] : [])].map((feature) => (
                      // Icon column + text column: a long line wraps under its own first word, never under the tick
                      <s-grid key={feature} gridTemplateColumns="auto 1fr" gap="small-200" alignItems="start">
                        <s-icon type="check" tone="success" size="small" />
                        <s-text>{feature}</s-text>
                      </s-grid>
                    ))}
                  </s-stack>

                  {isCurrent ? (
                    <s-button disabled inlineSize="fill">{t("billing_current_btn")}</s-button>
                  ) : (
                    <s-button
                      variant={plan.price === 0 ? "secondary" : "primary"}
                      inlineSize="fill"
                      loading={bool(busy)}
                      disabled={bool(isSubmitting || !!actionData?.confirmationUrl)}
                      onClick={() => choosePlan(plan.key)}
                    >
                      {plan.price === 0 ? t("billing_use_free") : t("billing_upgrade_to", { plan: plan.label })}
                    </s-button>
                  )}
                </s-stack>
              </s-box>
            );
          })}
        </s-grid>
      </s-query-container>

      <s-box paddingBlock="base">
        <s-paragraph color="subdued">{t("billing_footer")}</s-paragraph>
      </s-box>
    </s-page>
  );
}
