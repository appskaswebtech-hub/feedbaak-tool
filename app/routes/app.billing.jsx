// app/routes/app.billing.jsx

import { json, redirect }    from "@remix-run/node";
import { useLoaderData, useActionData, useNavigation, useSubmit } from "@remix-run/react";
import { useState, useEffect } from "react";
import { bool } from "../components/polaris";
import { authenticate }      from "../shopify.server";
import { PLANS, PLAN_KEYS }  from "../config/plans";
import {
  getShopPlanFromDB,
  updateShopPlan,
} from "../utils/planUtils";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";

// ─── UI Plan definitions ───────────────────────────────────────
const PLANS_UI = [
    {
      key: "free", color: "#f6f6f7", popular: false,
      featureKeys: [
        "billing_feat_1_survey",
        "billing_feat_basic_types",
        "billing_feat_email_notif",
        "billing_feat_standard_support",
      ],
    },
    {
      key: "pro", color: "#f0f7ff", popular: true,
      featureKeys: [
        "billing_feat_5_surveys",
        "billing_feat_all_types",
        "billing_feat_priority_support",
        "billing_feat_analytics",
      ],
    },
    {
      key: "advanced", color: "#f3f0ff", popular: false,
      featureKeys: [
        "billing_feat_unlimited",
        "billing_feat_all_types",
        "billing_feat_priority_support",
        "billing_feat_export",
      ],
    },
  ].map((ui) => ({ ...ui, ...PLANS[ui.key] }));

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const plan = await getShopPlanFromDB(session.shop);
  return json({ currentPlan: plan.name });
};

// ─── ACTION ───────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop     = session.shop;
  const formData = await request.formData();
  const planKey  = formData.get("plan");
  const returnLang = formData.get("returnLang") || "default";

  if (planKey === "free") {
    await updateShopPlan(shop, "free", null);
    const redirectUrl = returnLang !== "default" ? `/app?lang=${returnLang}` : "/app";
    return redirect(redirectUrl);
  }

  if (!PLAN_KEYS.includes(planKey)) {
    return json({ error: `Invalid plan: "${planKey}"` }, { status: 400 });
  }

  const selectedPlan = PLANS[planKey];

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
          test:      false,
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
  const { currentPlan } = useLoaderData();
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

  return (
    <s-page heading="Plans">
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
        <s-paragraph color="subdued">{t("billing_upgrade_hint")}</s-paragraph>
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
                    {plan.featureKeys.map((key) => (
                      <s-stack key={key} direction="inline" gap="small-200" alignItems="center">
                        <s-icon type="check" tone="success" size="small" />
                        <s-text>{t(key)}</s-text>
                      </s-stack>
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
