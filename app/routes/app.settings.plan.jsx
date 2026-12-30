// app/routes/app.settings.plan.jsx — Plans: the plan cards, upgrades, moving to Free, and the
// switch to a plan's lower price for merchants still billed an older, higher price.

import { json, redirect }    from "@remix-run/node";
import { useLoaderData, useActionData, useNavigation, useSubmit } from "@remix-run/react";
import { useState, useEffect } from "react";
import { bool } from "../components/polaris";
import { authenticate }      from "../shopify.server";
import { PLANS, PLAN_KEYS, PLAN_FEATURES, AI_PLAN_FEATURES, formatPrice } from "../config/plans";
import { aiReady } from "../utils/ai.server";
import { createPlanSubscription, getPriceDrop, loadSubscriptions } from "../utils/billing.server";
import { formatBillingDate } from "../utils/billing";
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

// The app's paid subscriptions that are still running on Shopify, plus an approved one that
// starts at the next billing date (status ACCEPTED, from "switch to the new price"): moving to
// Free must stop both, or the second one would start charging later.
async function activePlanSubscriptions(admin) {
  const res = await admin.graphql(`#graphql
    query ActivePlanSubscriptions {
      currentAppInstallation { activeSubscriptions { id name status } }
    }`);
  const body = await res.json();
  const active = body?.data?.currentAppInstallation?.activeSubscriptions ?? [];
  const recent = await loadSubscriptions(admin);
  const byId = new Map();
  for (const s of [...active, ...recent]) {
    const status = String(s.status).toUpperCase();
    if ((status === "ACTIVE" || status === "ACCEPTED") && PLAN_KEYS.includes(String(s.name).toLowerCase())) byId.set(s.id, s);
  }
  return [...byId.values()];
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
  const { admin, session } = await authenticate.admin(request);
  const plan = await getShopPlanFromDB(session.shop);
  // A paying merchant still billed an older, higher price is offered the current one
  const priceDrop = await getPriceDrop(admin, plan.name);
  // AI lines are listed only when the server has an AI provider, so the cards stay true
  return json({
    currentPlan: plan.name,
    aiAvailable: aiReady(),
    priceDrop: priceDrop ? { ...priceDrop, startsOn: formatBillingDate(priceDrop.startsAt) } : null,
  });
};

// ─── ACTION ───────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop     = session.shop;
  const formData = await request.formData();
  const planKey  = formData.get("plan");
  const returnLang = formData.get("returnLang") || "default";

  // Same plan, current (lower) price, starting at the next billing date. The plan comes from
  // the database, never from the form, and only shops billed above the current price can switch.
  if (formData.get("intent") === "switch-price") {
    const current = await getShopPlanFromDB(shop);
    const drop = await getPriceDrop(admin, current.name);
    if (!drop || drop.state !== "available") {
      return json({ error: "Your plan already uses the current price." }, { status: 400 });
    }
    try {
      const result = await createPlanSubscription({
        admin, shop, planKey: current.name,
        test: await isDevelopmentStore(admin),
        replacementBehavior: "APPLY_ON_NEXT_BILLING_CYCLE",
        returnPath: "/app/billing-return?switch=1",
      });
      return json(result, { status: result.error ? 400 : 200 });
    } catch (err) {
      console.error("[app.billing] switch-price error:", err);
      return json({ error: "Something went wrong. Please try again." }, { status: 500 });
    }
  }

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

  try {
    const result = await createPlanSubscription({ admin, shop, planKey, test: await isDevelopmentStore(admin) });
    return json(result, { status: result.error ? 400 : 200 });
  } catch (err) {
    console.error("[app.billing] action error:", err);
    return json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};

// ─── COMPONENT ──────────────────────────────────────────────────
export default function BillingPage() {
  const { currentPlan, aiAvailable, priceDrop } = useLoaderData();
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
  const switchPrice = () => {
    setSubmittingPlan("switch-price");
    submit({ intent: "switch-price", plan: currentPlan, returnLang: uiLanguage }, { method: "post" });
  };
  const dropPlanLabel = priceDrop ? (PLANS[priceDrop.plan]?.label ?? priceDrop.plan) : "";
  const fromDate = priceDrop?.startsOn ? `on ${priceDrop.startsOn}` : "at your next billing date";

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

      {priceDrop?.state === "available" && (
        <s-banner tone="success" heading={`Good news: the ${dropPlanLabel} plan now costs ${formatPrice(priceDrop.newPrice)} a month`}>
          <s-paragraph>
            {`You're billed ${formatPrice(priceDrop.oldPrice)} a month today. Switch to the new price: your current billing period stays as it is, and ${fromDate} you start paying ${formatPrice(priceDrop.newPrice)}. Your features don't change.`}
          </s-paragraph>
          <s-paragraph color="subdued">Shopify asks you to approve the new charge once. You are not charged twice.</s-paragraph>
          <s-button
            slot="secondary-actions"
            variant="primary"
            loading={bool(isSubmitting && submittingPlan === "switch-price")}
            disabled={bool(isSubmitting || !!actionData?.confirmationUrl)}
            onClick={switchPrice}
          >
            {`Switch to ${formatPrice(priceDrop.newPrice)} a month`}
          </s-button>
        </s-banner>
      )}
      {priceDrop?.state === "scheduled" && (
        <s-banner tone="success" heading="Your new price is set">
          {`${priceDrop.startsOn ? `From ${priceDrop.startsOn}` : "From your next billing date"} you pay ${formatPrice(priceDrop.newPrice)} a month for the ${dropPlanLabel} plan instead of ${formatPrice(priceDrop.oldPrice)}. Nothing else changes.`}
        </s-banner>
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
                    <s-heading>{plan.price === 0 ? t("billing_free") : `${formatPrice(plan.price)} USD`}</s-heading>
                    <s-text color="subdued">{plan.price > 0 ? t("billing_per_month") : "No charge"}</s-text>
                    {isCurrent && priceDrop && (
                      <s-text color="subdued">
                        {`You pay ${formatPrice(priceDrop.oldPrice)} until ${priceDrop.startsOn || "your next billing date"}${priceDrop.state === "scheduled" ? `, then ${formatPrice(priceDrop.newPrice)}` : ""}`}
                      </s-text>
                    )}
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
