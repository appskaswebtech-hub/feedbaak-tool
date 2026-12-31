// app/routes/app.settings.automations.jsx — Automations for finished thank-you page surveys:
//  1. Answer tags on the order and the customer (Pro and Advanced). Needs the optional scopes
//     write_orders / write_customers, which the merchant grants here (App Bridge scopes.request).
//  2. The Shopify Flow trigger "Survey completed" (every plan). Flow tells the app when a workflow
//     uses it (app/routes/flow.lifecycle.jsx); this page shows that status.
// Docs: https://shopify.dev/docs/api/app-bridge-library/apis/scopes
//       https://shopify.dev/docs/apps/build/flow/triggers

import { json } from "@remix-run/node";
import { useFetcher, useLoaderData, useNavigate } from "@remix-run/react";
import { useEffect, useMemo, useState } from "react";
import { SaveBar, useAppBridge } from "@shopify/app-bridge-react";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { planAllows } from "../config/plans";
import { getAutomationSettings } from "../utils/automation.server";
import { cleanPrefix, exampleTags, MAX_PREFIX_LENGTH, DEFAULT_TAG_PREFIX, scopesForTags, HAPPY_TAG, UNHAPPY_TAG } from "../utils/automation";
import { bool, Switch, TextField } from "../components/polaris";

const SAVE_BAR_ID = "automations-save-bar";

// [field name in Flow, variable for emails, what it holds]
const FLOW_FIELDS = [
  ["Unhappy customer", "{{unhappyCustomer}}", "True for 1-2 stars or an NPS score of 0-6"],
  ["Happy customer", "{{happyCustomer}}", "True for 4-5 stars or an NPS score of 9-10"],
  ["Rating summary", "{{ratingSummary}}", "The rating in words, for example: 2 out of 5 stars"],
  ["Star rating", "{{starRating}}", "1 to 5, or 0 when not asked"],
  ["NPS group", "{{npsGroup}}", "promoter, passive or detractor"],
  ["Answers", "{{answers}}", "Every question and answer"],
  ["Survey title", "{{surveyTitle}}", "The survey that was answered"],
  ["Marketing channel", "{{marketingChannel}}", "The How did you hear about us? answer"],
  ["Discount code", "{{discountCode}}", "The reward code, if one was given"],
  ["Order", "{{order.name}}", "The order, with its customer, products and tags"],
];

// Step-by-step workflows the merchant builds once in Shopify Flow. Names in quotes match the Flow editor.
const RECIPES = [
  {
    id: "unhappy-email",
    title: "Email your team when a customer is unhappy",
    badge: "Most useful",
    summary: "Get an email with the order, the rating and every answer when a customer gives 1-2 stars or an NPS score of 0-6. Reach out before they ask for a refund or leave a bad review.",
    steps: [
      'Press "Open Shopify Flow" below, then "Create workflow".',
      'Press "Select a trigger", search for "Survey completed" and choose it.',
      'Press the small handle under the trigger card and choose "Condition".',
      'Press "Add criteria", choose "Unhappy customer" and set it to True.',
      'Press the handle under "True", choose "Action", then search for "Send internal email" and choose it.',
      'Type your email address in "To". Copy the subject and the message below into the email.',
      'Name the workflow, for example "Unhappy customer alert", and press "Turn on workflow".',
    ],
    copies: [
      ["Email subject", "Unhappy customer on order {{order.name}}"],
      ["Email message", "Rating: {{ratingSummary}}\nCustomer: {{order.customer.displayName}} ({{order.email}})\nOrder: {{order.name}}\nSurvey: {{surveyTitle}}\nAnswers: {{answers}}"],
    ],
  },
  {
    id: "happy-tag",
    title: "Tag happy customers to ask for a review",
    badge: "Every plan",
    summary: "Add a tag to customers who gave 4-5 stars or an NPS score of 9-10. Then send that group a review request with Shopify Email or Klaviyo.",
    steps: [
      'Press "Open Shopify Flow" below, then "Create workflow".',
      'Press "Select a trigger", search for "Survey completed" and choose it.',
      'Press the small handle under the trigger card and choose "Condition".',
      'Press "Add criteria", choose "Happy customer" and set it to True.',
      'Press the handle under "True", choose "Action", then search for "Add customer tags" and choose it.',
      "Copy the tag below into Tags and press Enter.",
      'Name the workflow, for example "Happy customer tag", and press "Turn on workflow".',
    ],
    copies: [["Tag", "Review request"]],
  },
];

function openFlow() {
  window.open("shopify://admin/apps/flow", "_top");
}

/** Copies text; the clipboard API can be blocked inside the admin, so fall back to a hidden textarea. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch (_) {
      return false;
    }
  }
}

function CopyBox({ label, text, shopify }) {
  const copy = async () => {
    const ok = await copyText(text);
    try { shopify.toast.show(ok ? `${label} copied` : "Select the text and copy it", { isError: !ok }); } catch (_) { /* toast is optional */ }
  };
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" justifyContent="space-between" alignItems="center">
        <s-text type="strong">{label}</s-text>
        <s-button variant="secondary" icon="clipboard" onClick={copy} accessibilityLabel={`Copy ${label.toLowerCase()}`}>Copy</s-button>
      </s-stack>
      <s-box padding="small-200" background="subdued" borderRadius="base">
        <div style={{ whiteSpace: "pre-wrap", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: "13px", lineHeight: "20px", userSelect: "all" }}>{text}</div>
      </s-box>
    </s-stack>
  );
}

function RecipeCard({ recipe, open, onToggle, shopify }) {
  return (
    <s-box padding="base" border="base" borderRadius="base" background="base">
      <s-stack gap="base">
        <s-stack direction="inline" justifyContent="space-between" alignItems="center" gap="small-200">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-text type="strong">{recipe.title}</s-text>
            <s-badge tone="info">{recipe.badge}</s-badge>
          </s-stack>
          <s-button variant="secondary" icon={open ? "chevron-up" : "chevron-down"} onClick={onToggle}>
            {open ? "Hide steps" : "Show steps"}
          </s-button>
        </s-stack>
        <s-text color="subdued">{recipe.summary}</s-text>
        {open && (
          <s-stack gap="base">
            <s-ordered-list>
              {recipe.steps.map((step) => <s-list-item key={step}>{step}</s-list-item>)}
            </s-ordered-list>
            {recipe.copies.map(([label, text]) => <CopyBox key={label} label={label} text={text} shopify={shopify} />)}
            <s-box>
              <s-button variant="primary" icon="external" onClick={openFlow}>Open Shopify Flow</s-button>
            </s-box>
          </s-stack>
        )}
      </s-stack>
    </s-box>
  );
}

async function grantedScopes(scopes) {
  try { return (await scopes.query()).granted ?? []; } catch (_) { return []; }
}

export const loader = async ({ request }) => {
  const { session, scopes } = await authenticate.admin(request);
  const shop = session.shop;
  const plan = await getShopPlanFromDB(shop);

  let tableReady = true;
  let settings = { tagOrders: false, tagCustomers: false, tagPrefix: DEFAULT_TAG_PREFIX, flowEnabled: false, flowEventAt: null };
  let activity = { runs: 0, orders: 0, customers: 0, flows: 0, lastRunAt: null, lastError: null };
  try {
    settings = await getAutomationSettings(shop);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [runs, orders, customers, flows, last] = await Promise.all([
      prisma.automationRun.count({ where: { shop, createdAt: { gte: since } } }),
      prisma.automationRun.count({ where: { shop, createdAt: { gte: since }, orderTagged: true } }),
      prisma.automationRun.count({ where: { shop, createdAt: { gte: since }, customerTagged: true } }),
      prisma.automationRun.count({ where: { shop, createdAt: { gte: since }, flowSent: true } }),
      prisma.automationRun.findFirst({ where: { shop }, orderBy: { createdAt: "desc" }, select: { createdAt: true, error: true } }),
    ]);
    activity = { runs, orders, customers, flows, lastRunAt: last?.createdAt ?? null, lastError: last?.error ?? null };
  } catch (error) {
    tableReady = false; // the automation tables have not been created on this database yet
    console.error("[automations] could not read automations:", error?.message || error);
  }

  // Questions of the shop's surveys, only what the example tags need
  const surveys = await prisma.survey.findMany({
    where: { shop },
    select: { questions: { select: { text: true, isTextBox: true, isConditional: true, isMultiChoice: true, questionType: true, answers: { select: { text: true, haveTextBox: true } } } } },
  });

  return json({
    tableReady,
    tagsAllowed: planAllows(plan.name, "answerTags"),
    settings: { tagOrders: settings.tagOrders, tagCustomers: settings.tagCustomers, tagPrefix: settings.tagPrefix },
    flowEnabled: settings.flowEnabled,
    flowEventAt: settings.flowEventAt,
    granted: await grantedScopes(scopes),
    surveys,
    activity,
  });
};

export const action = async ({ request }) => {
  const { session, scopes } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  if (String(form.get("intent")) !== "save-tags") return json({ ok: false, message: "Unknown action." }, { status: 400 });

  const plan = await getShopPlanFromDB(shop);
  const tagOrders = form.get("tagOrders") === "true";
  const tagCustomers = form.get("tagCustomers") === "true";
  const tagPrefix = cleanPrefix(form.get("tagPrefix"));

  if ((tagOrders || tagCustomers) && !planAllows(plan.name, "answerTags")) {
    return json({ ok: false, message: "Answer tags are included in the Pro and Advanced plans." }, { status: 403 });
  }

  // The permission must be granted before tags can be written
  const granted = await grantedScopes(scopes);
  const missing = scopesForTags({ tagOrders, tagCustomers }).filter((s) => !granted.includes(s));
  if (missing.length > 0) {
    return json({ ok: false, message: "Allow the app to edit tags first: press Save and approve the permission Shopify shows." }, { status: 400 });
  }

  try {
    await prisma.shopAutomation.upsert({
      where: { shop },
      update: { tagOrders, tagCustomers, tagPrefix },
      create: { shop, tagOrders, tagCustomers, tagPrefix },
    });
  } catch (error) {
    console.error("[automations] save failed:", error?.message || error);
    return json({ ok: false, message: "Settings could not be saved. Try again in a moment." }, { status: 500 });
  }
  return json({ ok: true, message: "Automations saved" });
};

const formatDate = (value) => {
  if (!value) return null;
  try { return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); } catch (_) { return null; }
};

export default function Automations() {
  const { tableReady, tagsAllowed, settings, flowEnabled, flowEventAt, granted, surveys, activity } = useLoaderData();
  const fetcher = useFetcher();
  const navigate = useNavigate();
  const shopify = useAppBridge();

  const [tagOrders, setTagOrders] = useState(settings.tagOrders);
  const [tagCustomers, setTagCustomers] = useState(settings.tagCustomers);
  const [tagPrefix, setTagPrefix] = useState(settings.tagPrefix);
  const [error, setError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const [openRecipe, setOpenRecipe] = useState(flowEnabled ? null : RECIPES[0].id);
  const hasScoreQuestion = surveys.some((s) => (s.questions ?? []).some((q) => q.questionType === "rating" || q.questionType === "nps"));

  // After a save the loader returns the stored values: start again from them
  useEffect(() => {
    setTagOrders(settings.tagOrders);
    setTagCustomers(settings.tagCustomers);
    setTagPrefix(settings.tagPrefix);
  }, [settings.tagOrders, settings.tagCustomers, settings.tagPrefix]);

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) {
      setError("");
      try { shopify.toast.show(fetcher.data.message); } catch (_) { /* toast is optional */ }
    } else {
      setError(fetcher.data.message || "Settings could not be saved.");
    }
  }, [fetcher.state, fetcher.data, shopify]);

  const dirty = tagOrders !== settings.tagOrders || tagCustomers !== settings.tagCustomers || cleanPrefix(tagPrefix) !== settings.tagPrefix;
  const busy = fetcher.state !== "idle" || requesting;
  const locked = !tagsAllowed || !tableReady;
  const examples = useMemo(() => exampleTags({ surveys, prefix: tagPrefix }), [surveys, tagPrefix]);
  const missingScopes = scopesForTags({ tagOrders, tagCustomers }).filter((s) => !granted.includes(s));
  const missingWhat = [
    missingScopes.includes("write_orders") && "orders",
    missingScopes.some((s) => s.endsWith("_customers")) && "customers",
  ].filter(Boolean).join(" and ");

  const discard = () => {
    setTagOrders(settings.tagOrders);
    setTagCustomers(settings.tagCustomers);
    setTagPrefix(settings.tagPrefix);
    setError("");
  };

  const save = async () => {
    setError("");
    if (missingScopes.length > 0) {
      setRequesting(true);
      try {
        const response = await shopify.scopes.request(missingScopes);
        if (response?.result !== "granted-all") {
          setError("Tags were not turned on because the permission was not approved. Turn off the tags you don't want, or press Save again and approve.");
          return;
        }
      } catch (_) {
        setError("Shopify could not show the permission request. Reload the page and try again.");
        return;
      } finally {
        setRequesting(false);
      }
    }
    fetcher.submit({ intent: "save-tags", tagOrders: String(tagOrders), tagCustomers: String(tagCustomers), tagPrefix: cleanPrefix(tagPrefix) }, { method: "post" });
  };

  const lastRun = formatDate(activity.lastRunAt);
  const flowSince = formatDate(flowEventAt);

  return (
    <s-page heading="Automations">
      <s-link slot="breadcrumb-actions" href="/app/settings">Settings</s-link>

      <SaveBar id={SAVE_BAR_ID} open={dirty && !locked} discardConfirmation>
        <button variant="primary" onClick={save} loading={busy ? "" : undefined} disabled={busy}></button>
        <button onClick={discard} disabled={busy}></button>
      </SaveBar>

      {!tableReady && (
        <s-banner tone="critical" heading="Automations are not ready yet">
          The app's database needs an update before automations can be used. Your surveys and answers are not affected.
        </s-banner>
      )}

      {error && (
        <s-banner tone="critical" heading="Settings not saved" dismissible onDismiss={() => setError("")}>{error}</s-banner>
      )}

      {/* ── Answer tags ── */}
      <s-section heading="Tag orders and customers">
        <s-stack gap="base">
          {!tagsAllowed && (
            <s-banner tone="info" heading="Answer tags are included in the Pro and Advanced plans">
              Upgrade to tag every order and customer with their survey answers.
              <s-button slot="secondary-actions" variant="primary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
            </s-banner>
          )}
          <s-paragraph color="subdued">
            When a customer finishes a thank-you page survey, their answers are added as tags. Use the tags to filter orders,
            build customer segments, and run reports in Shopify.
          </s-paragraph>

          <Switch
            label="Add tags to the order"
            details="Tags show on the order and in the Orders filter."
            checked={tagOrders}
            onChange={(on) => setTagOrders(on === true)}
            disabled={bool(locked || busy)}
          />
          <Switch
            label="Add tags to the customer"
            details="Tags show on the customer profile and work in customer segments."
            checked={tagCustomers}
            onChange={(on) => setTagCustomers(on === true)}
            disabled={bool(locked || busy)}
          />

          <s-box maxInlineSize="360px">
            <TextField
              label="Tag prefix"
              details={`Starts every tag, so you can tell survey tags apart. Up to ${MAX_PREFIX_LENGTH} characters.`}
              value={tagPrefix}
              maxLength={MAX_PREFIX_LENGTH}
              onChange={(v) => setTagPrefix(v)}
              disabled={bool(locked || busy)}
              autocomplete="off"
            />
          </s-box>

          <s-stack gap="small-200">
            <s-text type="strong">Example tags from your surveys</s-text>
            <s-stack direction="inline" gap="small-200">
              {examples.map((tag) => <s-chip key={tag}>{tag}</s-chip>)}
            </s-stack>
            <s-text color="subdued">
              {`Choice answers, star ratings and NPS groups become tags. A star rating or NPS score also adds "${cleanPrefix(tagPrefix)}: ${HAPPY_TAG}" (4-5 stars, NPS 9-10) or "${cleanPrefix(tagPrefix)}: ${UNHAPPY_TAG}" (1-2 stars, NPS 0-6), so you can filter orders by one tag. Text answers and the text customers type in "Other" never do.`}
            </s-text>
          </s-stack>

          {tagsAllowed && missingScopes.length > 0 && (
            <s-banner tone="info">
              {`When you save, Shopify asks you to allow the app to tag ${missingWhat}. The app only adds tags; it never removes or changes anything else.`}
            </s-banner>
          )}
        </s-stack>
      </s-section>

      {/* ── Shopify Flow ── */}
      <s-section heading="Shopify Flow">
        <s-stack gap="base">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-text type="strong">Trigger: Survey completed</s-text>
            {flowEnabled
              ? <s-badge tone="success" icon="check-circle">Workflow active</s-badge>
              : <s-badge>No active workflow</s-badge>}
          </s-stack>
          <s-paragraph color="subdued">
            Shopify Flow is Shopify's free automation app. With the trigger "Survey completed" from this app, Flow can email your
            team, tag customers or start follow-ups by itself every time a customer finishes a thank-you page survey.
            Pick a ready-made workflow below and follow the steps; it takes about two minutes, once.
          </s-paragraph>
          {flowEnabled && flowSince && <s-text color="subdued">{`A workflow uses this trigger since ${flowSince}.`}</s-text>}
          <s-box>
            <s-button icon="external" onClick={openFlow}>Open Shopify Flow</s-button>
          </s-box>
        </s-stack>
      </s-section>

      <s-section heading="Ready-made workflows">
        <s-stack gap="base">
          {!hasScoreQuestion && (
            <s-banner tone="warning" heading="Add a star rating or NPS question first">
              These workflows look at the star rating or NPS score, and none of your surveys asks for one yet. Add a
              "Rating" or "NPS" question to the survey shown on the thank-you page.
              <s-button slot="secondary-actions" onClick={() => navigate("/app/analytics")}>Go to surveys</s-button>
            </s-banner>
          )}
          {RECIPES.map((recipe) => (
            <RecipeCard
              key={recipe.id}
              recipe={recipe}
              shopify={shopify}
              open={openRecipe === recipe.id}
              onToggle={() => setOpenRecipe(openRecipe === recipe.id ? null : recipe.id)}
            />
          ))}
          <s-text color="subdued">
            Shopify Flow needs the Flow app, which is free. If it is not installed, Shopify offers to install it when you press "Open Shopify Flow".
          </s-text>
        </s-stack>
      </s-section>

      <s-section heading="Data you can use in your own workflows">
        <s-stack gap="small-200">
          <s-paragraph color="subdued">
            Choose these fields in a Flow condition, or type the variable into an email or note. Flow also offers every order field, such as {"{{order.email}}"}.
          </s-paragraph>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Field</s-table-header>
              <s-table-header>In emails</s-table-header>
              <s-table-header>What it holds</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {FLOW_FIELDS.map(([name, variable, text]) => (
                <s-table-row key={name}>
                  <s-table-cell><s-text type="strong">{name}</s-text></s-table-cell>
                  <s-table-cell><s-text color="subdued">{variable}</s-text></s-table-cell>
                  <s-table-cell>{text}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-stack>
      </s-section>

      {/* ── Aside ── */}
      <s-section slot="aside" heading="Last 30 days" padding="none">
        <s-box padding="base">
          <s-stack gap="small-200">
            <s-stack direction="inline" justifyContent="space-between"><s-text>Surveys processed</s-text><s-text type="strong">{activity.runs}</s-text></s-stack>
            <s-stack direction="inline" justifyContent="space-between"><s-text>Orders tagged</s-text><s-text type="strong">{activity.orders}</s-text></s-stack>
            <s-stack direction="inline" justifyContent="space-between"><s-text>Customers tagged</s-text><s-text type="strong">{activity.customers}</s-text></s-stack>
            <s-stack direction="inline" justifyContent="space-between"><s-text>Flow workflows started</s-text><s-text type="strong">{activity.flows}</s-text></s-stack>
            <s-text color="subdued">{lastRun ? `Last run ${lastRun}` : "Nothing has run yet."}</s-text>
          </s-stack>
        </s-box>
        {activity.lastError && (
          <s-box padding="base">
            <s-banner tone="warning" heading="Last run had a problem">{activity.lastError}</s-banner>
          </s-box>
        )}
      </s-section>

      <s-section slot="aside" heading="How it works" padding="none">
        <s-box padding="base">
          <s-stack gap="small-200">
            <s-text>Automations run when a customer finishes a survey on the thank-you page, right after their answers are saved.</s-text>
            <s-text color="subdued">Storefront surveys have no order, so they don't run automations.</s-text>
            <s-text color="subdued">Each survey response runs once, even if it is sent twice.</s-text>
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}
