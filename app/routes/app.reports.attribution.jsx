// app/routes/app.attribution.jsx — Marketing attribution: which channels bring customers ("How did you hear about us?")
// Read-only page: reads surveys + responses from the DB and order totals from the Admin API (read_orders).

import { json } from "@remix-run/node";
import { useLoaderData, useNavigate, useNavigation } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { planAllows, PLAN_LABELS } from "../config/plans";
import { Select, MetricCard, bool } from "../components/polaris";
import {
  listChoiceQuestions, pickQuestion, collectResponses, summarize, PERIODS, periodStart,
} from "../utils/attribution";

const prisma = new PrismaClient();

const MAX_ORDER_LOOKUPS = 250; // newest orders whose totals we fetch per page load
const ORDER_BATCH = 50;

// Order totals for numeric order ids. Uses the orders search, which simply leaves out
// orders the app can't read (read_orders covers the last 60 days), so it never errors on old ids.
async function fetchOrderTotals(admin, orderIds) {
  const totals = new Map();
  let currency = null;
  let failed = false;

  for (let i = 0; i < orderIds.length; i += ORDER_BATCH) {
    const batch = orderIds.slice(i, i + ORDER_BATCH);
    try {
      const response = await admin.graphql(
        `#graphql
        query AttributionOrders($first: Int!, $query: String!) {
          orders(first: $first, query: $query) {
            nodes {
              legacyResourceId
              totalPriceSet { shopMoney { amount currencyCode } }
            }
          }
        }`,
        { variables: { first: batch.length, query: batch.map((id) => `id:${id}`).join(" OR ") } },
      );
      const body = await response.json();
      for (const node of body?.data?.orders?.nodes ?? []) {
        const amount = Number(node?.totalPriceSet?.shopMoney?.amount);
        if (!Number.isFinite(amount)) continue;
        totals.set(String(node.legacyResourceId), amount);
        currency = currency || node.totalPriceSet.shopMoney.currencyCode;
      }
    } catch (error) {
      failed = true;
      console.error("Attribution: order totals lookup failed:", error?.message || error);
    }
  }
  return { totals, currency, failed };
}

export const loader = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);

  // The attribution report is a Pro feature: on Free, show what it does and how to get it
  const plan = await getShopPlanFromDB(shop);
  if (!planAllows(plan.name, "attribution")) {
    return json({ locked: true, planLabel: PLAN_LABELS[plan.name] ?? "Free" });
  }

  const period = PERIODS.some((p) => p.value === url.searchParams.get("period"))
    ? url.searchParams.get("period")
    : "30";
  const requestedQuestion = url.searchParams.get("q") || "";
  const since = periodStart(period);

  const surveys = await prisma.survey.findMany({
    where: { shop },
    select: {
      title: true,
      questions: {
        select: {
          text: true, isMultiChoice: true, isConditional: true, isTextBox: true, questionType: true,
          answers: { select: { text: true, haveTextBox: true } },
        },
      },
    },
  });

  const questions = listChoiceQuestions(surveys);
  const question = pickQuestion(questions, requestedQuestion);

  const base = {
    period,
    questions: questions.map((q) => ({ key: q.key, text: q.text, surveys: q.surveys, suggested: q.suggested })),
    question: question ? { key: question.key, text: question.text, isMultiChoice: question.isMultiChoice, surveys: question.surveys } : null,
  };
  if (!question) return json({ ...base, summary: null });

  const feedbacks = await prisma.apiProxyData.findMany({
    where: { shop, ...(since ? { createdAt: { gte: since } } : {}) },
    select: { answers: true, orderId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });

  const responses = collectResponses(feedbacks, question);

  const orderIds = responses.filter((r) => r.orderId).map((r) => r.orderId).slice(0, MAX_ORDER_LOOKUPS);
  const revenue = orderIds.length
    ? await fetchOrderTotals(admin, orderIds)
    : { totals: new Map(), currency: null, failed: false };

  const summary = summarize(responses, question, revenue.totals);
  const otherAnswers = responses
    .filter((r) => r.otherText)
    .slice(0, 25)
    .map((r) => ({ text: r.otherText, createdAt: r.createdAt }));

  return json({
    ...base,
    summary,
    otherAnswers,
    revenue: {
      currency: revenue.currency,
      matchedOrders: revenue.totals.size,
      lookedUp: orderIds.length,
      ordersWithId: responses.filter((r) => r.orderId).length,
      total: [...revenue.totals.values()].reduce((s, v) => s + v, 0),
      failed: revenue.failed,
    },
  });
};

// ─── helpers ───
const formatMoney = (amount, currency) => {
  if (amount == null || !currency) return "—";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
  } catch (_) {
    return `${amount.toFixed(2)} ${currency}`;
  }
};
const pct = (share) => `${Math.round(share * 1000) / 10}%`;
const formatDate = (d) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export default function Attribution() {
  const data = useLoaderData();
  return data?.locked ? <AttributionLocked planLabel={data.planLabel} /> : <AttributionReport />;
}

function AttributionLocked({ planLabel }) {
  const navigate = useNavigate();
  return (
    <s-page heading="Marketing attribution">
      <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
      <s-section>
        <s-stack gap="base">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-heading>See which channels bring you customers</s-heading>
            <s-badge tone="info">Pro plan</s-badge>
          </s-stack>
          <s-paragraph>
            Ask &quot;How did you hear about us?&quot; after checkout and this report turns the answers into your marketing picture.
          </s-paragraph>
          <s-unordered-list>
            <s-list-item>Share of customers from each channel: Instagram, Google, friends and more</s-list-item>
            <s-list-item>Orders and revenue from each channel</s-list-item>
            <s-list-item>Any period: the last 7, 30 or 90 days, 12 months or all time</s-list-item>
          </s-unordered-list>
          <s-text color="subdued">{`Your store is on the ${planLabel} plan. Your answers are saved and appear here as soon as you upgrade.`}</s-text>
          <s-stack direction="inline" gap="small-200">
            <s-button variant="primary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
            <s-button variant="secondary" onClick={() => navigate("/app/manage")}>Read responses</s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}

function AttributionReport() {
  const { period, questions, question, summary, otherAnswers, revenue } = useLoaderData();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const loading = navigation.state === "loading" && navigation.location?.pathname === "/app/reports/attribution";

  const go = (next) => {
    const params = new URLSearchParams();
    params.set("period", next.period ?? period);
    const q = next.q ?? question?.key;
    if (q) params.set("q", q);
    navigate(`/app/reports/attribution?${params.toString()}`, { replace: true });
  };

  const periodLabel = PERIODS.find((p) => p.value === period)?.label ?? "";
  const hasRevenue = !!revenue?.currency && revenue.matchedOrders > 0;

  const exportCsv = () => {
    const header = ["Channel", "Responses", "Share", ...(hasRevenue ? ["Orders with amount", "Revenue", "Average order value"] : [])];
    const lines = summary.rows.map((r) => [
      r.channel, r.responses, pct(r.share),
      ...(hasRevenue ? [r.orders, r.revenue.toFixed(2), r.avgOrderValue == null ? "" : r.avgOrderValue.toFixed(2)] : []),
    ]);
    const csv = [header, ...lines].map((row) => row.map(csvCell).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `attribution-${period}-days-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  // ── No choice question in any survey yet ──
  if (!question) {
    return (
      <s-page heading="Marketing attribution">
        <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
        <s-section>
          <s-empty-state heading="Find out where your customers come from">
            <s-icon slot="graphic" type="chart-donut" />
            <s-text slot="subheading">
              Ask "How did you hear about us?" on the thank-you page. This report then shows which channels bring you customers and how much they spend.
            </s-text>
            <s-button slot="primary-action" variant="primary" icon="plus" onClick={() => navigate("/app/create-survey?surveyLang=default&template=attribution")}>
              Create attribution survey
            </s-button>
          </s-empty-state>
        </s-section>
      </s-page>
    );
  }

  const questionOptions = questions.map((q) => ({
    value: q.key,
    label: q.surveys.length > 1 ? `${q.text} (${q.surveys.length} surveys)` : `${q.text} (${q.surveys[0]})`,
  }));
  const maxResponses = Math.max(1, ...summary.rows.map((r) => r.responses));

  return (
    <s-page heading="Marketing attribution">
      <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
      <s-button slot="primary-action" variant="primary" icon="export" disabled={bool(!summary.total)} onClick={exportCsv}>
        Export CSV
      </s-button>
      <s-button slot="secondary-actions" onClick={() => navigate("/app/reports/surveys")}>All reports</s-button>

      {!questions.some((q) => q.suggested) && (
        <s-banner tone="info" heading="Tip: add a “How did you hear about us?” question">
          We are showing your first choice question. For marketing attribution, create a survey from the “How did you hear about us?” template.
          <s-button slot="secondary-actions" onClick={() => navigate("/app/create-survey?surveyLang=default&template=attribution")}>
            Create attribution survey
          </s-button>
        </s-banner>
      )}

      {revenue?.failed && (
        <s-banner tone="warning" heading="Order amounts could not be loaded">
          Channel counts are correct. Refresh the page to try loading order amounts again.
        </s-banner>
      )}

      <s-section>
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <Select
            label="Question"
            value={question.key}
            options={questionOptions}
            disabled={loading}
            onChange={(q) => go({ q })}
          />
          <Select
            label="Period"
            value={period}
            options={PERIODS}
            disabled={loading}
            onChange={(p) => go({ period: p })}
          />
        </s-grid>
      </s-section>

      <s-section heading="Overview">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr 1fr, @container (inline-size > 360px) 1fr 1fr, 1fr" gap="base">
            <MetricCard label="Responses" icon="chat" value={String(summary.total)} help={periodLabel} />
            <MetricCard
              label="Top channel"
              icon="star"
              value={summary.top ? summary.top.channel : "—"}
              help={summary.top ? `${pct(summary.top.share)} of customers` : "No answers yet"}
            />
            <MetricCard
              label="Revenue from answers"
              icon="chart-vertical"
              value={hasRevenue ? formatMoney(revenue.total, revenue.currency) : "—"}
              help={hasRevenue ? `${revenue.matchedOrders} orders` : "Shown for orders from the last 60 days"}
            />
            <MetricCard
              label="Top channel revenue"
              icon="chart-line"
              value={hasRevenue && summary.top ? formatMoney(summary.top.revenue, revenue.currency) : "—"}
              help={hasRevenue && summary.top?.avgOrderValue != null ? `Avg. order ${formatMoney(summary.top.avgOrderValue, revenue.currency)}` : summary.top ? summary.top.channel : ""}
            />
          </s-grid>
        </s-query-container>
      </s-section>

      <s-section heading="Channels" padding="none">
        {summary.total === 0 ? (
          <s-box padding="base">
            <s-stack gap="small-200">
              <s-text type="strong">No answers in this period</s-text>
              <s-text color="subdued">
                {`Nobody answered “${question.text}” in the ${periodLabel.toLowerCase()}. Try a longer period, or check that the survey is turned on.`}
              </s-text>
              {period !== "all" && (
                <s-stack direction="inline">
                  <s-button onClick={() => go({ period: "all" })}>Show all time</s-button>
                </s-stack>
              )}
            </s-stack>
          </s-box>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Channel</s-table-header>
              <s-table-header format="numeric">Responses</s-table-header>
              <s-table-header>Share</s-table-header>
              {hasRevenue && <s-table-header format="numeric">Revenue</s-table-header>}
              {hasRevenue && <s-table-header format="numeric">Avg. order</s-table-header>}
            </s-table-header-row>
            <s-table-body>
              {summary.rows.map((row) => (
                <s-table-row key={row.channel}>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-text type={summary.top && row.channel === summary.top.channel ? "strong" : undefined}>{row.channel}</s-text>
                      {summary.top && row.channel === summary.top.channel && <s-badge tone="success">Top</s-badge>}
                    </s-stack>
                  </s-table-cell>
                  <s-table-cell>{String(row.responses)}</s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-box inlineSize="120px">
                        <s-progress value={row.responses} max={maxResponses} accessibilityLabel={`${row.channel} share`} />
                      </s-box>
                      <s-text color="subdued">{pct(row.share)}</s-text>
                    </s-stack>
                  </s-table-cell>
                  {hasRevenue && <s-table-cell>{row.orders ? formatMoney(row.revenue, revenue.currency) : "—"}</s-table-cell>}
                  {hasRevenue && <s-table-cell>{row.avgOrderValue != null ? formatMoney(row.avgOrderValue, revenue.currency) : "—"}</s-table-cell>}
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>

      {otherAnswers.length > 0 && (
        <s-section heading="What customers wrote under “Other”">
          <s-stack gap="small-200">
            {otherAnswers.map((o, i) => (
              <s-stack key={i} direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                <s-text>{o.text}</s-text>
                <s-text color="subdued">{formatDate(o.createdAt)}</s-text>
              </s-stack>
            ))}
          </s-stack>
        </s-section>
      )}

      <s-section slot="aside" heading="How to read this" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-text color="subdued">Each order is counted once, using its latest answer.</s-text>
            {question.isMultiChoice && (
              <s-text color="subdued">Customers could pick more than one channel, so shares can add up to more than 100%.</s-text>
            )}
            <s-text color="subdued">
              Revenue uses the order total from Shopify. It is shown for orders from the last 60 days, up to the latest {MAX_ORDER_LOOKUPS} orders in this period.
            </s-text>
            {revenue && revenue.ordersWithId > revenue.matchedOrders && (
              <s-text color="subdued">{`${revenue.ordersWithId - revenue.matchedOrders} answered orders have no amount (older than 60 days or not found).`}</s-text>
            )}
          </s-stack>
        </s-box>
      </s-section>

      <s-section slot="aside" heading="Asked in" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-unordered-list>
            {question.surveys.map((t) => <s-list-item key={t}>{t}</s-list-item>)}
          </s-unordered-list>
        </s-box>
      </s-section>
    </s-page>
  );
}
