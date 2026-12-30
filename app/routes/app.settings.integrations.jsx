// app/routes/app.integrations.jsx — connect Klaviyo: finished survey responses are sent as Klaviyo events
// and saved on the customer's Klaviyo profile, for segments and flows.

import { json } from "@remix-run/node";
import { useFetcher, useLoaderData, useNavigate } from "@remix-run/react";
import { useEffect, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { bool, PasswordField, TextField, Switch } from "../components/polaris";
import { encryptSecret, decryptSecret } from "../utils/secrets.server";
import { getKlaviyoAccount, sendKlaviyoEvent } from "../utils/klaviyo.server";
import { buildTestEvent, EMAIL_PATTERN, SURVEY_METRIC, TEST_METRIC } from "../utils/klaviyo";
import { getShopPlanFromDB } from "../utils/planUtils";
import { klaviyoAllowed, PLAN_LABELS } from "../config/plans";

// Klaviyo private keys look like pk_<6 chars>_<hex>: allow letters, digits, "_" and "-".
const KEY_PATTERN = /^pk_[A-Za-z0-9_-]{10,200}$/;

// Official Klaviyo logo, exported from Klaviyo's brand guidelines into public/integrations/.
// If the file is missing the image hides itself and only the text heading shows.
const KLAVIYO_LOGO_URL = "/integrations/klaviyo-logo.png";

// Shows the logo only after the browser has loaded it, so a missing file never shows a broken image.
function KlaviyoLogo() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    const img = new Image();
    img.onload = () => { if (active) setLoaded(true); };
    img.src = KLAVIYO_LOGO_URL;
    return () => { active = false; };
  }, []);
  if (!loaded) return null;
  return (
    <img
      src={KLAVIYO_LOGO_URL}
      alt=""
      aria-hidden="true"
      width="28"
      height="28"
      style={{ display: "block", borderRadius: 6, objectFit: "contain" }}
    />
  );
}

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  let integration = null;
  let tableReady = true;
  try {
    integration = await prisma.shopIntegration.findUnique({ where: { shop } });
  } catch (error) {
    tableReady = false; // the ShopIntegration table has not been created on this database yet
    console.error("[integrations] could not read integrations:", error?.message || error);
  }

  let shopEmail = "";
  try {
    const res = await admin.graphql(`#graphql
      query IntegrationShop { shop { email } }`);
    const body = await res.json();
    shopEmail = body?.data?.shop?.email || "";
  } catch (_) { /* optional: only pre-fills the test email */ }

  const plan = await getShopPlanFromDB(shop);

  return json({
    tableReady,
    shopEmail,
    planAllowsKlaviyo: klaviyoAllowed(plan.name),
    planLabel: PLAN_LABELS[plan.name] ?? "Free",
    metric: SURVEY_METRIC,
    testMetric: TEST_METRIC,
    klaviyo: integration?.klaviyoApiKey
      ? {
          connected: true,
          enabled: integration.klaviyoEnabled,
          account: integration.klaviyoAccount,
          keyHint: integration.klaviyoKeyHint,
          sentCount: integration.klaviyoSentCount,
          lastSyncAt: integration.klaviyoLastSyncAt,
          lastError: integration.klaviyoLastError,
          lastErrorAt: integration.klaviyoLastErrorAt,
        }
      : { connected: false },
  });
};

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = String(form.get("intent") || "");

  // Klaviyo is on the Pro and Advanced plans. Pausing and disconnecting always work.
  const plan = await getShopPlanFromDB(shop);
  const needsPlan = intent === "connect" || intent === "test" || (intent === "toggle" && form.get("enabled") === "true");
  if (needsPlan && !klaviyoAllowed(plan.name)) {
    return json({ intent, ok: false, message: "Klaviyo is included in the Pro and Advanced plans. Upgrade to use it." }, { status: 403 });
  }

  try {
    if (intent === "connect") {
      // Drop spaces or line breaks that come along with a copy-paste.
      const apiKey = String(form.get("apiKey") || "").replace(/\s+/g, "");
      if (!KEY_PATTERN.test(apiKey)) {
        return json({ intent, ok: false, message: "That doesn't look like a Klaviyo private API key. It starts with pk_." });
      }
      const check = await getKlaviyoAccount(apiKey);
      if (!check.ok) return json({ intent, ok: false, message: check.message });

      const data = {
        klaviyoApiKey: encryptSecret(apiKey),
        klaviyoKeyHint: `pk_…${apiKey.slice(-4)}`,
        klaviyoAccount: check.account,
        klaviyoEnabled: true,
        klaviyoLastError: null,
        klaviyoLastErrorAt: null,
      };
      await prisma.shopIntegration.upsert({ where: { shop }, create: { shop, ...data }, update: data });
      return json({ intent, ok: true, message: `Connected to ${check.account}.` });
    }

    if (intent === "disconnect") {
      await prisma.shopIntegration.deleteMany({ where: { shop } });
      return json({ intent, ok: true, message: "Klaviyo disconnected. The API key was deleted from this app." });
    }

    const integration = await prisma.shopIntegration.findUnique({ where: { shop } });
    if (!integration?.klaviyoApiKey) return json({ intent, ok: false, message: "Connect Klaviyo first." });

    if (intent === "toggle") {
      const enabled = form.get("enabled") === "true";
      await prisma.shopIntegration.update({
        where: { shop },
        data: { klaviyoEnabled: enabled, ...(enabled ? { klaviyoLastError: null, klaviyoLastErrorAt: null } : {}) },
      });
      return json({ intent, ok: true, message: enabled ? "Sending responses to Klaviyo." : "Paused. Responses are not sent to Klaviyo." });
    }

    if (intent === "test") {
      const email = String(form.get("email") || "").trim();
      if (!EMAIL_PATTERN.test(email)) return json({ intent, ok: false, message: "Enter a valid email address for the test." });
      const apiKey = decryptSecret(integration.klaviyoApiKey);
      if (!apiKey) return json({ intent, ok: false, message: "The saved key can no longer be read. Disconnect and connect again." });
      const result = await sendKlaviyoEvent(apiKey, buildTestEvent({ email, shop }));
      if (!result.ok) return json({ intent, ok: false, message: result.message });
      return json({ intent, ok: true, message: `Test event sent. In Klaviyo, open the profile of ${email}: a "${TEST_METRIC}" event appears within a few minutes.` });
    }

    return json({ intent, ok: false, message: "Unknown action." }, { status: 400 });
  } catch (error) {
    console.error(`[integrations] ${intent} failed for ${shop}:`, error?.message || error);
    return json({ intent, ok: false, message: "Something went wrong. Please try again." }, { status: 500 });
  }
};

const formatDate = (value) => {
  if (!value) return "Never";
  try { return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); } catch (_) { return String(value); }
};

// Runs in the browser around the server action. If the request never reaches the app (a dropped
// connection gives "TypeError: Failed to fetch"), show a message and keep the page instead of the
// full-page error. Every other error and every Shopify auth response is passed on unchanged.
export const clientAction = async ({ request, serverAction }) => {
  try {
    return await serverAction();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    let intent = "";
    try { intent = String((await request.clone().formData()).get("intent") || ""); } catch (_) { /* optional */ }
    return {
      intent,
      ok: false,
      networkError: true,
      message: "Could not reach the app. Check your internet connection, reload the page and try again.",
    };
  }
};

// After a dropped connection, do not reload the page data straight away: that request would
// fail the same way and replace the page with the full-page error.
export const shouldRevalidate = ({ actionResult, defaultShouldRevalidate }) => {
  if (actionResult?.networkError) return false;
  return defaultShouldRevalidate;
};

export default function Integrations() {
  const { tableReady, shopEmail, klaviyo, metric, testMetric, planAllowsKlaviyo, planLabel } = useLoaderData();
  const fetcher = useFetcher();
  const navigate = useNavigate();
  const shopify = useAppBridge();
  const [apiKey, setApiKey] = useState("");
  const [testEmail, setTestEmail] = useState(shopEmail || "");
  const busy = fetcher.state !== "idle";
  const busyIntent = busy ? String(fetcher.formData?.get("intent") || "") : "";
  const result = fetcher.data;

  useEffect(() => {
    if (fetcher.state !== "idle" || !result) return;
    if (result.ok) {
      try { shopify.toast.show(result.message); } catch (_) { /* toast is optional */ }
      if (result.intent === "connect") setApiKey("");
    }
  }, [fetcher.state, result, shopify]);

  const submit = (data) => fetcher.submit(data, { method: "post" });

  return (
    <s-page heading="Integrations">
      <s-link slot="breadcrumb-actions" href="/app/settings">Settings</s-link>
      <s-stack gap="base">
        {!tableReady && (
          <s-banner tone="critical" heading="Integrations are not ready yet">
            The database table for integrations is missing. Run the SQL script prisma/manual_sql/2026_add_shop_integration_table.sql, then reload this page.
          </s-banner>
        )}

        <s-section>
          <s-stack gap="base">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <KlaviyoLogo />
              <s-heading>Klaviyo</s-heading>
              {klaviyo.connected
                ? <s-badge tone={klaviyo.enabled ? "success" : "warning"}>{klaviyo.enabled ? "Connected" : "Paused"}</s-badge>
                : <s-badge>Not connected</s-badge>}
              {!planAllowsKlaviyo && <s-badge tone="info">Pro plan</s-badge>}
            </s-stack>
            <s-paragraph>
              Send every finished survey to Klaviyo. Each response becomes a &quot;{metric}&quot; event on the customer&apos;s profile, and each answer is saved as a profile property named after the question. Use them to build segments (for example, customers who found you on Instagram) and to start flows.
            </s-paragraph>

            {!planAllowsKlaviyo && (
              <s-banner tone="info" heading="Klaviyo is included in the Pro and Advanced plans">
                {klaviyo.connected
                  ? `Your store is on the ${planLabel} plan, so responses are not sent to Klaviyo. Your connection is kept: upgrade and sending starts again.`
                  : `Your store is on the ${planLabel} plan. Upgrade to Pro to send every finished survey to Klaviyo.`}
                <s-button slot="secondary-actions" variant="primary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
              </s-banner>
            )}

            {result && !result.ok && (
              <s-banner tone="critical">{result.message}</s-banner>
            )}

            {!klaviyo.connected && !planAllowsKlaviyo ? null : !klaviyo.connected ? (
              <s-stack gap="base">
                <s-box padding="base" background="subdued" borderRadius="base">
                  <s-stack gap="small-200">
                    <s-text type="strong">How to get your private API key</s-text>
                    <s-ordered-list>
                      <s-list-item>In Klaviyo, open Settings &gt; Account &gt; API keys (only Owners, Admins and Managers can do this).</s-list-item>
                      <s-list-item>Click Create Private API Key and name it, for example &quot;Feedback Tool&quot;.</s-list-item>
                      <s-list-item>Choose Custom Key and give these two permissions: Accounts: Read Access, and Events: Full Access. Nothing else is needed.</s-list-item>
                      <s-list-item>Click Create, copy the key (it starts with pk_) and paste it below. Klaviyo shows the key only once.</s-list-item>
                    </s-ordered-list>
                  </s-stack>
                </s-box>
                <PasswordField
                  label="Klaviyo private API key"
                  placeholder="pk_..."
                  value={apiKey}
                  onChange={setApiKey}
                  autocomplete="off"
                  details="The key is stored encrypted and is never shown again or shared."
                  disabled={bool(busy || !tableReady)}
                />
                <s-stack direction="inline">
                  <s-button variant="primary" loading={bool(busyIntent === "connect")} disabled={bool(busy || !tableReady || !apiKey.trim())}
                    onClick={() => submit({ intent: "connect", apiKey })}>
                    Connect Klaviyo
                  </s-button>
                </s-stack>
              </s-stack>
            ) : (
              <s-stack gap="base">
                <s-grid gridTemplateColumns="repeat(auto-fit, minmax(180px, 1fr))" gap="base">
                  <s-box padding="base" border="base" borderRadius="base">
                    <s-stack gap="small-300">
                      <s-text color="subdued">Account</s-text>
                      <s-text type="strong">{klaviyo.account || "Klaviyo"}</s-text>
                      <s-text color="subdued">Key {klaviyo.keyHint}</s-text>
                    </s-stack>
                  </s-box>
                  <s-box padding="base" border="base" borderRadius="base">
                    <s-stack gap="small-300">
                      <s-text color="subdued">Responses sent</s-text>
                      <s-text type="strong">{Number(klaviyo.sentCount || 0).toLocaleString()}</s-text>
                    </s-stack>
                  </s-box>
                  <s-box padding="base" border="base" borderRadius="base">
                    <s-stack gap="small-300">
                      <s-text color="subdued">Last sent</s-text>
                      <s-text type="strong">{formatDate(klaviyo.lastSyncAt)}</s-text>
                    </s-stack>
                  </s-box>
                </s-grid>

                {klaviyo.lastError && (
                  <s-banner tone={klaviyo.enabled ? "warning" : "critical"} heading={klaviyo.enabled ? "Last send failed" : "Sending is paused"}>
                    {klaviyo.lastError} ({formatDate(klaviyo.lastErrorAt)})
                  </s-banner>
                )}

                <Switch
                  label="Send finished survey responses to Klaviyo"
                  details="Only responses with an email address are sent: thank-you page orders with an email and logged-in storefront customers. Sending a response never subscribes anyone to marketing."
                  checked={klaviyo.enabled}
                  onChange={(on) => submit({ intent: "toggle", enabled: String(on) })}
                  disabled={bool(busy)}
                />

                <s-divider />

                <s-stack gap="small-200">
                  <s-text type="strong">Send a test event</s-text>
                  <s-paragraph color="subdued">
                    Checks that the key can send events. It adds a &quot;{testMetric}&quot; event to this email&apos;s Klaviyo profile and does not start any flow.
                  </s-paragraph>
                  <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr auto, 1fr" gap="small-200" alignItems="end">
                    <TextField label="Email" value={testEmail} onChange={setTestEmail} disabled={bool(busy)} />
                    <s-button loading={bool(busyIntent === "test")} disabled={bool(busy || !testEmail.trim())} onClick={() => submit({ intent: "test", email: testEmail })}>
                      Send test event
                    </s-button>
                  </s-grid>
                </s-stack>

                <s-divider />

                <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                  <s-text color="subdued">Only responses finished after connecting are sent.</s-text>
                  <s-button tone="critical" variant="secondary" loading={bool(busyIntent === "disconnect")} disabled={bool(busy)} onClick={() => submit({ intent: "disconnect" })}>
                    Disconnect
                  </s-button>
                </s-stack>
              </s-stack>
            )}
          </s-stack>
        </s-section>

        <s-section heading="In Klaviyo">
          <s-unordered-list>
            <s-list-item>Segments: use the profile property named after your question, for example &quot;How did you hear about us?&quot; equals &quot;Instagram&quot;.</s-list-item>
            <s-list-item>Flows: start a flow with the &quot;{metric}&quot; metric and filter on the answer, the survey title or the discount code.</s-list-item>
            <s-list-item>The data in Klaviyo belongs to your Klaviyo account. To delete a customer&apos;s data there, use Klaviyo&apos;s own privacy tools.</s-list-item>
          </s-unordered-list>
        </s-section>
      </s-stack>
    </s-page>
  );
}
