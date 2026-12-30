// app/routes/app.settings._index.jsx — Settings: automations, integrations and the plan, each with
// its current status. Sub-pages: /app/settings/automations, /integrations, /plan.

import { json } from "@remix-run/node";
import { useLoaderData, useNavigate } from "@remix-run/react";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { klaviyoAllowed, planAllows, PLAN_LABELS } from "../config/plans";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const plan = await getShopPlanFromDB(shop);

  // Each lookup is separate, so a table that does not exist yet never breaks the page
  let automation = null;
  let integration = null;
  try { automation = await prisma.shopAutomation.findUnique({ where: { shop } }); } catch (error) { console.error("[settings] automations:", error?.message || error); }
  try { integration = await prisma.shopIntegration.findUnique({ where: { shop }, select: { klaviyoEnabled: true, klaviyoAccount: true } }); } catch (error) { console.error("[settings] integrations:", error?.message || error); }

  const tagsAllowed = planAllows(plan.name, "answerTags");
  return json({
    planLabel: PLAN_LABELS[plan.name] ?? "Free",
    tagsAllowed,
    tagsOn: tagsAllowed && Boolean(automation?.tagOrders || automation?.tagCustomers),
    flowOn: Boolean(automation?.flowEnabled),
    klaviyoAllowed: klaviyoAllowed(plan.name),
    klaviyoOn: Boolean(integration?.klaviyoEnabled),
    klaviyoAccount: integration?.klaviyoAccount ?? null,
  });
};

function SettingsRow({ icon, heading, description, status, onOpen, last }) {
  return (
    <>
    <s-clickable onClick={onOpen} accessibilityLabel={`Open ${heading}`} padding="base">
      <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-box padding="small-200" borderRadius="base" background="subdued"><s-icon type={icon} /></s-box>
          <s-stack gap="small-300">
            <s-text type="strong">{heading}</s-text>
            <s-text color="subdued">{description}</s-text>
          </s-stack>
        </s-stack>
        <s-stack direction="inline" gap="small-200" alignItems="center">
          {status}
          <s-icon type="chevron-right" color="subdued" />
        </s-stack>
      </s-stack>
    </s-clickable>
    {!last && <s-divider />}
    </>
  );
}

export default function Settings() {
  const d = useLoaderData();
  const navigate = useNavigate();

  const automationStatus = !d.tagsAllowed && !d.flowOn
    ? <s-badge>Flow on every plan · tags on Pro</s-badge>
    : d.tagsOn || d.flowOn
      ? <s-badge tone="success">{[d.tagsOn && "Tags on", d.flowOn && "Flow connected"].filter(Boolean).join(" · ")}</s-badge>
      : <s-badge>Off</s-badge>;

  const klaviyoStatus = !d.klaviyoAllowed
    ? <s-badge>Pro plan</s-badge>
    : d.klaviyoOn ? <s-badge tone="success">Klaviyo connected</s-badge> : <s-badge>Not connected</s-badge>;

  return (
    <s-page heading="Settings" inlineSize="base">
      <s-section padding="none">
        <SettingsRow
          icon="automation"
          heading="Automations"
          description="Tag orders and customers from survey answers, and start Shopify Flow workflows."
          status={automationStatus}
          onOpen={() => navigate("/app/settings/automations")}
        />
        <SettingsRow
          icon="connect"
          heading="Integrations"
          description="Send survey answers to Klaviyo profiles for segments and flows."
          status={klaviyoStatus}
          onOpen={() => navigate("/app/settings/integrations")}
        />
        <SettingsRow
          icon="plan"
          heading="Plan"
          description="Your plan, what it includes, and upgrades or downgrades."
          status={<s-badge tone={d.planLabel === "Free" ? undefined : "success"}>{`${d.planLabel} plan`}</s-badge>}
          onOpen={() => navigate("/app/settings/plan")}
          last
        />
      </s-section>
    </s-page>
  );
}
