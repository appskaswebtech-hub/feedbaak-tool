// app/routes/app.reports._index.jsx — Analytics: one place for the three report pages.
// Each card shows a live figure and opens its page (/app/reports/surveys, /attribution, /ai-insights).
// Plan-gated reports say which plan unlocks them, as Shopify's app design guidelines ask.

import { json } from "@remix-run/node";
import { useLoaderData, useNavigate } from "@remix-run/react";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { aiInsightsPerDay, planAllows } from "../config/plans";
import { aiReady } from "../utils/ai.server";
import { listChoiceQuestions, collectResponses, summarize, periodStart } from "../utils/attribution";

const formatDate = (value) => {
  if (!value) return null;
  try { return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" }); } catch (_) { return null; }
};

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const plan = await getShopPlanFromDB(shop);
  const since = periodStart("30");

  const [total, last30, latest, surveys] = await Promise.all([
    prisma.apiProxyData.count({ where: { shop } }),
    prisma.apiProxyData.count({ where: { shop, createdAt: { gte: since } } }),
    prisma.apiProxyData.findFirst({ where: { shop }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.survey.findMany({ where: { shop }, select: { title: true, questions: { include: { answers: true } } } }),
  ]);

  // Top channel over the last 30 days (Pro); never blocks the page
  const attributionAllowed = planAllows(plan.name, "attribution");
  let topChannel = null;
  if (attributionAllowed) {
    try {
      const question = listChoiceQuestions(surveys).find((q) => q.suggested);
      if (question) {
        const rows = await prisma.apiProxyData.findMany({
          where: { shop, createdAt: { gte: since } },
          select: { answers: true, orderId: true, createdAt: true },
          orderBy: { createdAt: "desc" },
          take: 5000,
        });
        const { total: answered, top } = summarize(collectResponses(rows, question), question);
        if (top?.channel) topChannel = { name: top.channel, share: Math.round((top.share ?? 0) * 100), answered };
      }
    } catch (error) {
      console.error("[analytics] attribution summary failed:", error?.message || error);
    }
  }

  // AI insights (Advanced, and only when the server has an AI provider)
  const insightsAllowed = aiInsightsPerDay(plan.name) > 0;
  let lastInsightAt = null;
  if (insightsAllowed) {
    try {
      const last = await prisma.surveyInsight.findFirst({ where: { shop }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      lastInsightAt = last?.createdAt ?? null;
    } catch (error) {
      console.error("[analytics] could not read insights:", error?.message || error);
    }
  }

  return json({
    total,
    last30,
    lastResponseAt: latest?.createdAt ?? null,
    attributionAllowed,
    topChannel,
    insightsAllowed,
    insightsReady: aiReady(),
    lastInsightAt,
  });
};

function ReportCard({ icon, heading, badge, description, children, action }) {
  return (
    <s-section>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-icon type={icon} />
            <s-heading>{heading}</s-heading>
          </s-stack>
          {badge}
        </s-stack>
        <s-paragraph color="subdued">{description}</s-paragraph>
        <s-box padding="base" borderRadius="base" background="subdued">{children}</s-box>
        <s-box>{action}</s-box>
      </s-stack>
    </s-section>
  );
}

export default function Analytics() {
  const d = useLoaderData();
  const navigate = useNavigate();
  const lastResponse = formatDate(d.lastResponseAt);
  const lastInsight = formatDate(d.lastInsightAt);

  return (
    <s-page heading="Analytics">
      <s-query-container>
        <s-grid gridTemplateColumns="@container (inline-size > 900px) 1fr 1fr 1fr, @container (inline-size > 560px) 1fr 1fr, 1fr" gap="base">
          <ReportCard
            icon="chart-vertical"
            heading="Survey results"
            description="Answers to every question: shares for each choice, star ratings, NPS and responses over time."
            action={<s-button variant="primary" onClick={() => navigate("/app/reports/surveys")}>View survey results</s-button>}
          >
            <s-stack gap="small-300">
              <s-text color="subdued">Responses, last 30 days</s-text>
              <s-text type="strong">{d.last30.toLocaleString()}</s-text>
              <s-text color="subdued">{lastResponse ? `${d.total.toLocaleString()} in total · last on ${lastResponse}` : "No responses yet"}</s-text>
            </s-stack>
          </ReportCard>

          <ReportCard
            icon="chart-donut"
            heading="Marketing attribution"
            badge={d.attributionAllowed ? null : <s-badge>Pro plan</s-badge>}
            description="Which channels bring you buyers, from the How did you hear about us? question, with the revenue from each."
            action={d.attributionAllowed
              ? <s-button onClick={() => navigate("/app/reports/attribution")}>View attribution</s-button>
              : <s-button onClick={() => navigate("/app/settings/plan")}>See plans</s-button>}
          >
            {!d.attributionAllowed ? (
              <s-text color="subdued">Available on the Pro and Advanced plans.</s-text>
            ) : d.topChannel ? (
              <s-stack gap="small-300">
                <s-text color="subdued">Top channel, last 30 days</s-text>
                <s-stack direction="inline" gap="small-200" alignItems="center">
                  <s-text type="strong">{d.topChannel.name}</s-text>
                  <s-badge tone="success">{`${d.topChannel.share}%`}</s-badge>
                </s-stack>
                <s-text color="subdued">{`Based on ${d.topChannel.answered} answers`}</s-text>
              </s-stack>
            ) : (
              <s-text color="subdued">Add a How did you hear about us? question to a survey to see your channels.</s-text>
            )}
          </ReportCard>

          <ReportCard
            icon="magic"
            heading="AI insights"
            badge={d.insightsAllowed ? null : <s-badge>Advanced plan</s-badge>}
            description="A short summary of what customers write: the main themes, positive and negative feedback, and suggested next steps."
            action={d.insightsAllowed
              ? <s-button onClick={() => navigate("/app/reports/ai-insights")}>Open AI insights</s-button>
              : <s-button onClick={() => navigate("/app/settings/plan")}>See plans</s-button>}
          >
            {!d.insightsAllowed ? (
              <s-text color="subdued">Available on the Advanced plan.</s-text>
            ) : !d.insightsReady ? (
              <s-text color="subdued">AI insights are not available right now. Your answers are safe and all other reports work.</s-text>
            ) : (
              <s-stack gap="small-300">
                <s-text color="subdued">Last report</s-text>
                <s-text type="strong">{lastInsight ?? "Not created yet"}</s-text>
              </s-stack>
            )}
          </ReportCard>
        </s-grid>
      </s-query-container>
    </s-page>
  );
}
