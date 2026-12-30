// app/routes/app.billing-return.jsx
//
// Shopify redirects here after the merchant approves (or cancels) billing.
// This is where we ACTUALLY update the ShopPlan table — only after confirmation.

import { json }      from "@remix-run/node";
import { useEffect } from "react";
import { useNavigate, useLoaderData, useSearchParams } from "@remix-run/react";
import { authenticate } from "../shopify.server";
import { PLANS }        from "../config/plans";
import { updateShopPlan } from "../utils/planUtils";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";

// ─── GraphQL: fetch the current active subscription from Shopify ───
const ACTIVE_SUBSCRIPTION_QUERY = `#graphql
  query {
    currentAppInstallation {
      activeSubscriptions {
        id
        name
        status
      }
    }
  }
`;

// ─── LOADER ───────────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  try {
    const response = await admin.graphql(ACTIVE_SUBSCRIPTION_QUERY);
    const data     = await response.json();

    const activeSubscriptions =
      data?.data?.currentAppInstallation?.activeSubscriptions ?? [];

    const activeSub = activeSubscriptions.find(
      (sub) => sub.status === "ACTIVE"
    );

    if (activeSub) {
      const planKey  = activeSub.name.toLowerCase();
      const planMeta = PLANS[planKey];

      await updateShopPlan(shop, planKey, activeSub.id);

      console.log(`[billing-return] ✅ Plan updated → ${planKey} for ${shop}`);

      return json({
        ok:   true,
        plan: {
          name:  planKey,
          label: planMeta?.label ?? planKey,
        },
      });
    }

    console.warn(
      `[billing-return] ⚠️ No ACTIVE subscription found for ${shop}. Resetting to free.`
    );
    await updateShopPlan(shop, "free", null);

    return json({ ok: false, plan: null });

  } catch (err) {
    console.error("[billing-return] error:", err);
    return json({ ok: false, plan: null });
  }
};

// ─── COMPONENT ────────────────────────────────────────────────────
export default function BillingReturnPage() {
  const { ok, plan } = useLoaderData();
  const navigate     = useNavigate();
  const [searchParams] = useSearchParams();

  // ── Language from URL ──────────────────────────────────────
  const uiLanguage = searchParams.get("lang") || "default";
  const uiLangIso  = LANG_KEY_TO_ISO[uiLanguage] ?? "en";
  const t          = getT(uiLangIso);

  const billingUrl = uiLanguage === "default"
    ? "/app/settings/plan"
    : `/app/settings/plan?lang=${uiLanguage}`;

  useEffect(() => {
    const timer = setTimeout(() => navigate(billingUrl), 5000);
    return () => clearTimeout(timer);
  }, [navigate, billingUrl]);

  return (
    <s-page heading="Plans">
      <s-section>
        <s-stack gap="base" alignItems="center">
          {ok && plan ? (
            <s-banner tone="success" heading={t("billing_return_success")}>
              {t("billing_return_now_on", { plan: plan.label ?? plan.name })}
            </s-banner>
          ) : (
            <s-banner tone="warning" heading={t("billing_return_fail")}>
              {t("billing_return_fail_desc")}
            </s-banner>
          )}
          <s-spinner size="large" accessibilityLabel="Redirecting" />
          <s-text color="subdued">{t("billing_return_redirect")}</s-text>
        </s-stack>
      </s-section>
    </s-page>
  );
}