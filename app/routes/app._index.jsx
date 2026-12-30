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

  // Steps 1 and 3 can't always be detected, so the merchant can tick them off (kept in this browser only)
  const [manualDone, setManualDone] = useState({});
  useEffect(() => {
    try { setManualDone(JSON.parse(window.localStorage.getItem("ft-setup-steps") || "{}")); } catch (_) { /* ignore */ }
  }, []);
  const toggleManual = (n) => {
    setManualDone((prev) => {
      const next = { ...prev, [n]: !prev[n] };
      try { window.localStorage.setItem("ft-setup-steps", JSON.stringify(next)); } catch (_) { /* ignore */ }
      return next;
    });
  };

  const steps = [
    { n: 1, title: t("guide_step1_title"), body: t("guide_step1_body"),
      done: blockSeen || !!manualDone[1], manual: !blockSeen,
      action: { content: t("guide_step1_btn"), href: checkoutEditorUrl, icon: "external" } },
    { n: 2, title: t("guide_step2_title"), body: t("guide_step2_body"),
      done: surveys.length > 0,
      action: { content: t("guide_step2_btn"), onAction: goCreate, disabled: hasReachedLimit, icon: "plus" } },
    { n: 4, title: t("guide_step4_title"), body: t("guide_step4_body"),
      done: hasResponses || !!manualDone[4], manual: !hasResponses,
      action: { content: t("guide_step4_btn"), onAction: () => navigate("/app/manage") } },
  ];
  const doneCount = steps.filter((x) => x.done).length;
  const allDone = doneCount === steps.length;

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

      {/* ── Setup guide ── */}
      <s-section heading="Setup guide">
        <s-stack gap="base">
          <s-paragraph color="subdued">{t("guide_subtitle")}</s-paragraph>
          <s-stack gap="small-200">
            <s-text>{allDone ? "All steps completed. Your survey is live." : `${doneCount} of ${steps.length} steps completed`}</s-text>
            <s-progress value={doneCount} max={steps.length} tone={allDone ? "success" : undefined} accessibilityLabel="Setup progress" />
          </s-stack>

          {steps.map((step, i) => (
            <s-box key={step.n} padding="base" borderRadius="base" border="base" background={step.done ? "subdued" : "base"}>
              <s-stack direction="inline" gap="base" alignItems="start">
                <s-icon type={step.done ? "check-circle-filled" : "circle"} tone={step.done ? "success" : "neutral"} />
                <s-stack gap="small-200">
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    <s-heading>{`${i + 1}. ${step.title}`}</s-heading>
                    {step.done && <s-badge tone="success">{t("guide_done")}</s-badge>}
                  </s-stack>
                  <s-paragraph color="subdued">{step.body}</s-paragraph>
                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    {step.action.href ? (
                      <s-button href={step.action.href} target="_blank" icon={step.action.icon} variant={step.done ? "secondary" : "primary"}>
                        {step.action.content}
                      </s-button>
                    ) : (
                      <s-button icon={step.action.icon} variant={step.done ? "secondary" : "primary"} disabled={bool(step.action.disabled)} onClick={step.action.onAction}>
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
          ))}
        </s-stack>
      </s-section>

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
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}
