// app/routes/app._index.jsx

import { json } from "@remix-run/node";
import { useLoaderData, useNavigate } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { useState, useEffect } from "react";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";
import { getSurveyStatus, STATUS_BADGE } from "../utils/surveyStatus";
import { bool, MetricCard } from "../components/polaris";
import { listChoiceQuestions, collectResponses, summarize, periodStart } from "../utils/attribution";

import { MAX_SURVEYS, PLAN_LABELS, PLANS, formatPrice, planAllows, questionLimitFor } from "../config/plans";
import { getPriceDrop } from "../utils/billing.server";

const prisma = new PrismaClient();

const getLang = (survey) =>
  survey.language ?? (survey.isFrenchVersion ? "french" : "default");

// Polaris badge tones for survey status ("attention" is a Polaris React tone; web components use "warning")
const statusTone = (status) => {
  const tone = STATUS_BADGE[status]?.tone;
  return tone === "attention" ? "warning" : tone;
};

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const shopPlan = await getShopPlanFromDB(shop);
  const planName = shopPlan.name ?? "free";
  const rawLimit = questionLimitFor(planName);

  const surveys = await prisma.survey.findMany({
    where: { shop },
    include: { questions: { include: { answers: true } } },
  });

  const usedLanguages = surveys.map((s) => getLang(s));
  const totalQuestions = surveys.reduce((sum, s) => sum + (s.questions?.length || 0), 0);

  let singleCount = 0, multiCount = 0, condCount = 0, textCount = 0;
  surveys.forEach((s) =>
    s.questions?.forEach((q) => {
      if (q.isConditional) condCount++;
      else if (q.isMultiChoice) multiCount++;
      else if (q.isTextBox) textCount++;
      else singleCount++;
    })
  );

  const [setupRow, responseCount] = await Promise.all([
    prisma.shopSetup.findUnique({ where: { shop } }),
    prisma.apiProxyData.count({ where: { shop } }),
  ]);

  // Top marketing channel over the last 30 days (read-only; never blocks the page)
  let attribution = null;
  const attributionAllowed = planAllows(planName, "attribution"); // Pro feature
  try {
    const attributionQuestion = attributionAllowed ? listChoiceQuestions(surveys).find((q) => q.suggested) : null;
    if (attributionQuestion) {
      const recentFeedbacks = await prisma.apiProxyData.findMany({
        where: { shop, createdAt: { gte: periodStart("30") } },
        select: { answers: true, orderId: true, createdAt: true },
        orderBy: { createdAt: "desc" },
      });
      const { total, top } = summarize(collectResponses(recentFeedbacks, attributionQuestion), attributionQuestion);
      attribution = { total, topChannel: top?.channel ?? null, topShare: top?.share ?? 0 };
    }
  } catch (error) {
    console.error("Home attribution summary failed:", error?.message || error);
  }

  // Paying shops still billed an older, higher price see a short note (Free shops: no Shopify call)
  let priceDrop = null;
  if (PLANS[planName]?.price > 0) {
    const drop = await getPriceDrop(admin, planName);
    if (drop?.state === "available") priceDrop = { plan: drop.plan, oldPrice: drop.oldPrice, newPrice: drop.newPrice };
  }

  return json({
    priceDrop,
    attribution,
    attributionAllowed,
    blockSeen: !!setupRow?.blockSeenAt,
    hasResponses: responseCount > 0,
    responseCount,
    surveys, shop, planName,
    questionLimit: rawLimit === Infinity ? null : rawLimit,
    maxSurveys: MAX_SURVEYS, usedLanguages, totalQuestions,
    typeCounts: { singleCount, multiCount, condCount, textCount },
  });
};

// ─── COMPONENT ────────────────────────────────────────────────
export default function DashboardIndex() {
  const {
    surveys, shop, planName, questionLimit,
    maxSurveys, blockSeen, hasResponses, responseCount, attribution, attributionAllowed, priceDrop,
  } = useLoaderData();

  const navigate = useNavigate();
  const t = getT(LANG_KEY_TO_ISO.default ?? "en");

  const checkoutEditorUrl = `https://admin.shopify.com/store/${shop.replace(".myshopify.com", "")}/settings/checkout/editor?page=thank-you`;
  const hasReachedLimit = surveys.length >= maxSurveys;
  const goCreate = () => navigate("/app/create-survey?surveyLang=default");

  const themeEditorUrl = `https://admin.shopify.com/store/${shop.replace(".myshopify.com", "")}/themes/current/editor?context=apps`;

  // Some steps can't always be detected, so the merchant can tick them off (kept in this browser only).
  // Keys are fixed step ids (1 = thank-you block, 4 = responses, 5 = theme), not positions.
  const [manualDone, setManualDone] = useState({});
  const [guideHidden, setGuideHidden] = useState(false);
  useEffect(() => {
    try {
      setManualDone(JSON.parse(window.localStorage.getItem("ft-setup-steps") || "{}"));
      setGuideHidden(window.localStorage.getItem("ft-setup-hidden") === "1");
    } catch (_) { /* ignore */ }
  }, []);
  const toggleManual = (n) => {
    setManualDone((prev) => {
      const next = { ...prev, [n]: !prev[n] };
      try { window.localStorage.setItem("ft-setup-steps", JSON.stringify(next)); } catch (_) { /* ignore */ }
      return next;
    });
  };
  const setHidden = (hidden) => {
    setGuideHidden(hidden);
    try { window.localStorage.setItem("ft-setup-hidden", hidden ? "1" : "0"); } catch (_) { /* ignore */ }
  };

  // Theme app extension status from the live theme (App Bridge app.extensions(); read-only, optional)
  const [theme, setTheme] = useState({ checked: false, popup: false, inline: false });
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const list = await window.shopify?.app?.extensions?.();
        if (!alive || !Array.isArray(list)) return;
        const blocks = list.filter((e) => e?.type === "theme_app_extension").flatMap((e) => e.activations || []);
        const isActive = (handle) => blocks.some((b) => b?.handle === handle && b?.status === "active");
        setTheme({ checked: true, popup: isActive("survey_popup"), inline: isActive("survey_inline") });
      } catch (_) { /* older App Bridge or blocked: the merchant can tick the step off */ }
    })();
    return () => { alive = false; };
  }, []);

  // Which steps apply depends on where the merchant's surveys are shown
  const hasSurvey = surveys.length > 0;
  const needsThankYou = !hasSurvey || surveys.some((s) => (s.placement || "thankyou") !== "storefront");
  const needsTheme = surveys.some((s) => s.placement === "storefront" || s.placement === "both");
  const themeOn = theme.popup || theme.inline;

  const steps = [
    { n: 2, title: t("guide_step2_title"), body: t("guide_step2_body"),
      done: hasSurvey,
      action: { content: t("guide_step2_btn"), onAction: goCreate, disabled: hasReachedLimit, icon: "plus" } },
    needsThankYou && { n: 1, title: t("guide_step1_title"), body: t("guide_step1_body"),
      done: blockSeen || !!manualDone[1], manual: !blockSeen,
      waitNote: hasSurvey ? null : "Create your survey first. Until then the block has nothing to show.",
      action: { content: t("guide_step1_btn"), href: checkoutEditorUrl, icon: "external" } },
    needsTheme && { n: 5, title: "Turn on the survey in your theme",
      body: 'You have a survey for store pages. In the theme editor, open App embeds and turn on "Feedback survey pop-up", or add the "Feedback survey" block to a page for an inline survey. Then click Save.',
      done: themeOn || !!manualDone[5], manual: !themeOn,
      status: theme.checked ? `Live theme: pop-up ${theme.popup ? "on" : "off"}, inline block ${theme.inline ? "added" : "not added"}` : null,
      action: { content: "Open theme editor", href: themeEditorUrl, icon: "external" } },
    { n: 4, title: t("guide_step4_title"), body: t("guide_step4_body"),
      done: hasResponses || !!manualDone[4], manual: !hasResponses,
      action: { content: t("guide_step4_btn"), onAction: () => navigate("/app/manage") } },
  ].filter(Boolean);
  const doneCount = steps.filter((x) => x.done).length;
  const allDone = doneCount === steps.length;
  const nextStep = steps.find((x) => !x.done); // only this step gets the primary button

  const activeCount = surveys.filter((s) => getSurveyStatus(s) === "active").length;
  const planLabel = PLAN_LABELS[planName] ?? planName;
  const questionsText = questionLimit === null ? t("unlimited_questions") : `${questionLimit} ${t("questions_per_survey_label")}`;
  const recent = [...surveys].sort((a, b) => b.id - a.id).slice(0, 5);

  return (
    <s-page heading="Home">
      <s-button slot="primary-action" variant="primary" icon="plus" disabled={bool(hasReachedLimit)} onClick={goCreate}>
        {t("create_new_survey")}
      </s-button>

      {priceDrop && (
        <s-banner tone="success" heading={`Good news: your ${PLAN_LABELS[priceDrop.plan] ?? priceDrop.plan} plan now costs ${formatPrice(priceDrop.newPrice)} a month`} dismissible>
          {`You're billed ${formatPrice(priceDrop.oldPrice)} today. Switch on the Plans page; the new price starts at your next billing date.`}
          <s-button slot="secondary-actions" onClick={() => navigate("/app/settings/plan")}>See the new price</s-button>
        </s-banner>
      )}

      {hasReachedLimit && (
        <s-banner tone="warning" heading={`${t("max_survey_limit")} (${maxSurveys}/${maxSurveys})`}>
          {t("delete_to_create")}
        </s-banner>
      )}

      {/* ── Setup guide (can be hidden once every step is done; comes back if a new step appears) ── */}
      {(!guideHidden || !allDone) && (
      <s-section heading="Setup guide">
        <s-stack gap="base">
          <s-paragraph color="subdued">{t("guide_subtitle")}</s-paragraph>
          {!allDone && (
            <s-box padding="small-200" borderRadius="base" background="subdued">
              <s-grid gridTemplateColumns="auto 1fr" gap="small-200" alignItems="start">
                <s-icon type="info" tone="info" />
                <s-text>
                  {nextStep?.n === 2
                    ? "Do the steps in order. Start by creating your survey: the thank-you page block and the theme blocks only show a survey that exists and is turned on."
                    : `Do the steps in order. Next: ${nextStep?.title ?? ""}.`}
                </s-text>
              </s-grid>
            </s-box>
          )}
          <s-stack gap="small-200">
            <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
              <s-text>{allDone ? "All steps completed. Your survey is live." : `${doneCount} of ${steps.length} steps completed`}</s-text>
              {allDone && <s-button variant="tertiary" icon="hide" onClick={() => setHidden(true)}>Hide guide</s-button>}
            </s-stack>
            <s-progress value={doneCount} max={steps.length} tone={allDone ? "success" : undefined} accessibilityLabel="Setup progress" />
          </s-stack>

          {steps.map((step, i) => {
            const isNext = step === nextStep;
            return (
            <s-box key={step.n} padding="base" borderRadius="base" border="base" background={step.done ? "subdued" : "base"}>
              <s-stack direction="inline" gap="base" alignItems="start">
                <s-icon type={step.done ? "check-circle-filled" : "circle"} tone={step.done ? "success" : "neutral"} />
                <s-stack gap="small-200">
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-heading>{`${i + 1}. ${step.title}`}</s-heading>
                    {step.done && <s-badge tone="success">{t("guide_done")}</s-badge>}
                    {isNext && <s-badge tone="info">Next step</s-badge>}
                  </s-stack>
                  <s-paragraph color="subdued">{step.body}</s-paragraph>
                  {step.status && <s-text color="subdued">{step.status}</s-text>}
                  {!step.done && step.waitNote && (
                    <s-grid gridTemplateColumns="auto 1fr" gap="small-200" alignItems="center">
                      <s-icon type="alert-circle" tone="warning" size="small" />
                      <s-text tone="warning">{step.waitNote}</s-text>
                    </s-grid>
                  )}
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    {step.action.href ? (
                      <s-button href={step.action.href} target="_blank" icon={step.action.icon} variant={isNext ? "primary" : "secondary"}>
                        {step.action.content}
                      </s-button>
                    ) : (
                      <s-button icon={step.action.icon} variant={isNext ? "primary" : "secondary"} disabled={bool(step.action.disabled)} onClick={step.action.onAction}>
                        {step.action.content}
                      </s-button>
                    )}
                    {step.manual && (
                      <s-button variant="tertiary" onClick={() => toggleManual(step.n)}>
                        {step.done ? t("guide_mark_not_done") : t("guide_mark_done")}
                      </s-button>
                    )}
                  </s-stack>
                </s-stack>
              </s-stack>
            </s-box>
            );
          })}
        </s-stack>
      </s-section>
      )}

      {/* ── Overview ── */}
      <s-section heading="Overview">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr, 1fr" gap="base">
            <MetricCard icon="clipboard-checklist" label={t("total_surveys")} value={`${surveys.length} / ${maxSurveys}`} help="Surveys created in this store" />
            <MetricCard icon="status-active" tone="success" label="Active surveys" value={activeCount} help="Visible to customers right now" />
            <MetricCard icon="chat" label="Responses" value={responseCount} help="Answers collected so far" />
          </s-grid>
        </s-query-container>
      </s-section>

      {/* ── Recent surveys ── */}
      <s-section heading="Recent surveys" padding="none">
        {recent.length === 0 ? (
          <s-box padding="base">
            <s-empty-state heading={t("no_surveys_yet")}>
              <s-icon slot="graphic" type="clipboard-checklist" />
              <s-text slot="subheading">{t("no_surveys_desc")}</s-text>
              <s-button slot="primary-action" variant="primary" icon="plus" disabled={bool(hasReachedLimit)} onClick={goCreate}>
                {t("create_new_survey")}
              </s-button>
            </s-empty-state>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Survey</s-table-header>
              <s-table-header listSlot="inline">Status</s-table-header>
              <s-table-header format="numeric">Questions</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {recent.map((survey) => {
                const status = getSurveyStatus(survey);
                return (
                  <s-table-row key={survey.id}>
                    <s-table-cell><s-text type="strong">{survey.title}</s-text></s-table-cell>
                    <s-table-cell><s-badge tone={statusTone(status)}>{STATUS_BADGE[status]?.label ?? status}</s-badge></s-table-cell>
                    <s-table-cell>{survey.questions?.length || 0}</s-table-cell>
                    <s-table-cell>
                      <s-button variant="tertiary" icon="edit" onClick={() => navigate(`/app/create-survey?edit=${survey.id}`)}>Edit</s-button>
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
        )}
        {surveys.length > recent.length && (
          <s-box padding="base">
            <s-button variant="tertiary" onClick={() => navigate("/app/analytics")}>{`View all ${surveys.length} surveys`}</s-button>
          </s-box>
        )}
      </s-section>

      {/* ── Aside: plan + help ── */}
      <s-section slot="aside" heading="Your plan" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-text type="strong">{`${planLabel} ${t("plan_label")}`}</s-text>
              <s-badge tone={planName === "free" ? "neutral" : "success"}>{planName === "free" ? "Free" : "Paid"}</s-badge>
            </s-stack>
            <s-text color="subdued">{questionsText}</s-text>
            <s-text color="subdued">{shop}</s-text>
            <s-button variant="secondary" onClick={() => navigate("/app/settings/plan")}>{t("manage_plan")}</s-button>
          </s-stack>
        </s-box>
      </s-section>

      <s-section slot="aside" heading="Marketing attribution" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            {!attributionAllowed ? (
              <>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-text type="strong">See which channels bring you customers</s-text>
                  <s-badge tone="info">Pro</s-badge>
                </s-stack>
                <s-text color="subdued">Share, orders and revenue for each channel, from your “How did you hear about us?” answers.</s-text>
              </>
            ) : attribution?.topChannel ? (
              <>
                <s-text color="subdued">Top channel, last 30 days</s-text>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-text type="strong">{attribution.topChannel}</s-text>
                  <s-badge tone="success">{`${Math.round(attribution.topShare * 100)}%`}</s-badge>
                </s-stack>
                <s-text color="subdued">{`Based on ${attribution.total} answers`}</s-text>
              </>
            ) : attribution ? (
              <s-text color="subdued">No answers in the last 30 days yet.</s-text>
            ) : (
              <s-text color="subdued">Ask “How did you hear about us?” to see which channels bring you customers.</s-text>
            )}
            <s-stack direction="inline">
              {attributionAllowed
                ? <s-button variant="secondary" icon="chart-donut" onClick={() => navigate("/app/reports/attribution")}>View attribution</s-button>
                : <s-button variant="secondary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>}
            </s-stack>
          </s-stack>
        </s-box>
      </s-section>

      <s-section slot="aside" heading="Quick links" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-button variant="tertiary" onClick={() => navigate("/app/analytics")}>Manage surveys</s-button>
            <s-button variant="tertiary" onClick={() => navigate("/app/manage")}>Read responses</s-button>
            <s-button variant="tertiary" onClick={() => navigate("/app/reports/surveys")}>View reports</s-button>
            <s-button variant="tertiary" onClick={() => navigate("/app/reports/attribution")}>Marketing attribution</s-button>
            <s-button variant="tertiary" icon="external" href={checkoutEditorUrl} target="_blank">Open checkout editor</s-button>
            <s-button variant="tertiary" icon="external" href={themeEditorUrl} target="_blank">Open theme editor</s-button>
            {guideHidden && allDone && <s-button variant="tertiary" onClick={() => setHidden(false)}>Show setup guide</s-button>}
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}
