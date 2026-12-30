// app/routes/app.insights.jsx — AI insights: themes, sentiment, summary and next steps from survey answers.
// Numbers are counted by the app (utils/insights.server.js); the AI groups written answers into themes.
// Reports are saved in SurveyInsight, so opening the page again costs nothing.

import { json } from "@remix-run/node";
import { useActionData, useLoaderData, useNavigate, useNavigation, useSubmit } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { aiInsightsPerDay, PLAN_LABELS } from "../config/plans";
import { PERIODS, periodStart } from "../utils/attribution";
import { aiReady, aiErrorMessage, AiError } from "../utils/ai.server";
import { questionIndex, buildDataset, analyzeDataset, MAX_ROWS, MAX_TEXTS } from "../utils/insights.server";
import { Select, MetricCard, bool } from "../components/polaris";

const prisma = new PrismaClient();

const ALL = "__all__";
const DAY_MS = 24 * 60 * 60 * 1000;
const INSIGHT_PERIODS = PERIODS.filter((p) => p.value !== "7"); // a week is usually too few answers

const parseResult = (text) => { try { return JSON.parse(text); } catch (_) { return null; } };

function readFilters(url, surveyTitles) {
  const survey = url.searchParams.get("survey");
  const period = url.searchParams.get("period");
  return {
    survey: survey && surveyTitles.includes(survey) ? survey : ALL,
    period: INSIGHT_PERIODS.some((p) => p.value === period) ? period : "90",
  };
}

async function surveyTitlesFor(shop) {
  const groups = await prisma.apiProxyData.groupBy({
    by: ["surveyTitle"],
    where: { shop, surveyTitle: { not: null } },
    _count: { _all: true },
    orderBy: { _count: { surveyTitle: "desc" } },
  });
  return groups.map((g) => g.surveyTitle).filter(Boolean);
}

async function usedToday(shop) {
  return prisma.surveyInsight.count({ where: { shop, createdAt: { gte: new Date(Date.now() - DAY_MS) } } });
}

async function latestInsight(shop, filters) {
  return prisma.surveyInsight.findFirst({
    where: { shop, period: filters.period, surveyTitle: filters.survey === ALL ? null : filters.survey },
    orderBy: { createdAt: "desc" },
  });
}

async function loadRows(shop, filters) {
  const since = periodStart(filters.period);
  return prisma.apiProxyData.findMany({
    where: {
      shop,
      ...(filters.survey === ALL ? {} : { surveyTitle: filters.survey }),
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    select: { answers: true },
    orderBy: { createdAt: "desc" },
    take: MAX_ROWS,
  });
}

const insightPayload = (row) =>
  row ? { id: row.id, createdAt: row.createdAt, responseCount: row.responseCount, result: parseResult(row.result) } : null;

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const plan = await getShopPlanFromDB(shop);
  const limit = aiInsightsPerDay(plan.name);
  const planLabel = PLAN_LABELS[plan.name] ?? "Free";

  if (limit <= 0) return json({ locked: true, planLabel });

  const surveyTitles = await surveyTitlesFor(shop);
  const filters = readFilters(new URL(request.url), surveyTitles);
  const [insight, used] = await Promise.all([latestInsight(shop, filters), usedToday(shop)]);

  return json({
    locked: false,
    planLabel,
    ready: aiReady(),
    surveyTitles,
    filters,
    insight: insightPayload(insight),
    usage: { used, limit },
    maxTexts: MAX_TEXTS,
  });
};

// ─── ACTION ───────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  const plan = await getShopPlanFromDB(shop);
  const limit = aiInsightsPerDay(plan.name);
  if (limit <= 0) {
    return json({ ok: false, error: "AI insights are on the Advanced plan.", limitReached: true }, { status: 403 });
  }
  if (!aiReady()) {
    return json({ ok: false, error: "AI insights are not available right now. Please try again later." }, { status: 503 });
  }

  const form = await request.formData();
  const surveyTitles = await surveyTitlesFor(shop);
  const filters = readFilters(
    new URL(`http://x/?survey=${encodeURIComponent(form.get("survey") ?? "")}&period=${encodeURIComponent(form.get("period") ?? "")}`),
    surveyTitles,
  );

  const rows = await loadRows(shop, filters);
  const surveys = await prisma.survey.findMany({
    where: { shop },
    select: {
      questions: {
        select: {
          text: true, questionType: true, isTextBox: true, isConditional: true, isMultiChoice: true,
          answers: { select: { text: true, haveTextBox: true } },
        },
      },
    },
  });
  const dataset = buildDataset(rows, questionIndex(surveys));
  if (dataset.responseCount === 0) {
    return json({ ok: false, error: "There are no responses for this survey and period yet. Try a longer period." }, { status: 400 });
  }

  // Same answers as the last report from the past day: show that report again, free.
  const previous = await latestInsight(shop, filters);
  if (previous && previous.responseCount === dataset.responseCount && Date.now() - new Date(previous.createdAt).getTime() < DAY_MS) {
    return json({ ok: true, reused: true });
  }

  if ((await usedToday(shop)) >= limit) {
    return json({
      ok: false,
      limitReached: true,
      error: `You have created ${limit} AI reports in the last 24 hours, the most your ${PLAN_LABELS[plan.name]} plan allows. Your latest reports stay available below.`,
    }, { status: 429 });
  }

  let storeName = "";
  try {
    const res = await admin.graphql(`#graphql
      query InsightShopName { shop { name } }`);
    storeName = (await res.json())?.data?.shop?.name ?? "";
  } catch (_) { /* the store name only helps the wording */ }

  try {
    const { result, model } = await analyzeDataset(dataset, {
      storeName,
      surveyTitle: filters.survey === ALL ? "All surveys" : filters.survey,
      periodLabel: INSIGHT_PERIODS.find((p) => p.value === filters.period)?.label ?? "",
    });
    await prisma.surveyInsight.create({
      data: {
        shop,
        surveyTitle: filters.survey === ALL ? null : filters.survey,
        period: filters.period,
        responseCount: dataset.responseCount,
        textCount: dataset.texts.length,
        result: JSON.stringify(result),
        model: model ?? null,
      },
    });
    console.log(`[insights] shop=${shop} survey=${filters.survey === ALL ? "all" : "one"} period=${filters.period} responses=${dataset.responseCount} texts=${result.analysedTexts}`);
    return json({ ok: true });
  } catch (err) {
    if (err instanceof AiError) {
      console.error(`[insights] AI ${err.code} for ${shop}`);
      return json({ ok: false, error: aiErrorMessage(err) }, { status: 502 });
    }
    console.error("[insights] failed:", err);
    return json({ ok: false, error: "Could not create the report. Please try again." }, { status: 500 });
  }
};

// ─── UI ───────────────────────────────────────────────────────
const pct = (n) => `${Math.round(n * 100)}%`;
const formatDateTime = (d) =>
  new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const SENTIMENT_BADGE = {
  positive: { tone: "success", label: "Positive" },
  negative: { tone: "critical", label: "Negative" },
  mixed: { tone: "warning", label: "Mixed" },
  neutral: { tone: "neutral", label: "Neutral" },
};

export default function Insights() {
  const data = useLoaderData();
  return data.locked ? <InsightsLocked planLabel={data.planLabel} /> : <InsightsReport />;
}

function InsightsLocked({ planLabel }) {
  const navigate = useNavigate();
  return (
    <s-page heading="AI insights">
      <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
      <s-section>
        <s-stack gap="base">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-heading>Understand every answer in seconds</s-heading>
            <s-badge tone="info">Advanced plan</s-badge>
          </s-stack>
          <s-paragraph>AI reads your survey answers and tells you what customers love, what bothers them and what to do next.</s-paragraph>
          <s-unordered-list>
            <s-list-item>Top themes with real customer quotes</s-list-item>
            <s-list-item>Positive, neutral and negative share of written answers</s-list-item>
            <s-list-item>A short summary and suggested next steps</s-list-item>
            <s-list-item>Ratings, NPS and top answers per question, counted exactly</s-list-item>
          </s-unordered-list>
          <s-text color="subdued">{`Your store is on the ${planLabel} plan. Your answers are saved and can be analysed as soon as you upgrade.`}</s-text>
          <s-stack direction="inline" gap="small-200">
            <s-button variant="primary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
            <s-button variant="secondary" onClick={() => navigate("/app/manage")}>Read responses</s-button>
          </s-stack>
        </s-stack>
      </s-section>
    </s-page>
  );
}

function InsightsReport() {
  const { ready, surveyTitles, filters, insight, usage, planLabel, maxTexts } = useLoaderData();
  const actionData = useActionData();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const submit = useSubmit();

  const generating = navigation.state === "submitting" && navigation.formMethod?.toLowerCase() === "post";
  const loading = navigation.state === "loading" && navigation.location?.pathname === "/app/reports/ai-insights";
  const result = insight?.result;
  const left = Math.max(0, usage.limit - usage.used);

  const go = (next) => {
    const params = new URLSearchParams({ survey: next.survey ?? filters.survey, period: next.period ?? filters.period });
    navigate(`/app/reports/ai-insights?${params.toString()}`, { replace: true });
  };
  const generate = () => submit({ survey: filters.survey, period: filters.period }, { method: "post" });

  const surveyOptions = [{ value: ALL, label: "All surveys" }, ...surveyTitles.map((t) => ({ value: t, label: t }))];
  const periodLabel = INSIGHT_PERIODS.find((p) => p.value === filters.period)?.label ?? "";

  if (surveyTitles.length === 0) {
    return (
      <s-page heading="AI insights">
        <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
        <s-section>
          <s-empty-state heading="No answers to analyse yet">
            <s-icon slot="graphic" type="magic" />
            <s-text slot="subheading">Once customers answer your surveys, AI turns the answers into themes, sentiment and next steps here.</s-text>
            <s-button slot="primary-action" variant="primary" onClick={() => navigate("/app/analytics")}>Go to surveys</s-button>
          </s-empty-state>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading="AI insights">
      <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
      <s-button
        slot="primary-action"
        variant="primary"
        icon="magic"
        disabled={bool(!ready || generating || loading || left === 0)}
        loading={bool(generating)}
        onClick={generate}
      >
        {result ? "Refresh insights" : "Generate insights"}
      </s-button>
      <s-button slot="secondary-actions" onClick={() => navigate("/app/manage")}>Read responses</s-button>

      {!ready && (
        <s-banner tone="warning" heading="AI insights are not available right now">
          Your saved reports are still shown below. Please try again later.
        </s-banner>
      )}
      {actionData?.ok === false && actionData.error && !generating && (
        <s-banner tone={actionData.limitReached ? "warning" : "critical"}>{actionData.error}</s-banner>
      )}
      {actionData?.reused && !generating && (
        <s-banner tone="info">No new answers since this report, so it is still up to date. It did not count toward your daily reports.</s-banner>
      )}
      {generating && (
        <s-banner tone="info" heading="Reading your answers…">This usually takes 10–40 seconds. Please keep this page open.</s-banner>
      )}

      <s-section>
        <s-grid gridTemplateColumns="1fr 1fr" gap="base">
          <Select label="Survey" value={filters.survey} options={surveyOptions} disabled={bool(loading || generating)} onChange={(survey) => go({ survey })} />
          <Select label="Period" value={filters.period} options={INSIGHT_PERIODS} disabled={bool(loading || generating)} onChange={(period) => go({ period })} />
        </s-grid>
      </s-section>

      {!result ? (
        <s-section>
          <s-stack gap="small-200" alignItems="center">
            <s-icon type="magic" />
            <s-text type="strong">No report for this survey and period yet</s-text>
            <s-text color="subdued">{`Click “Generate insights” to analyse answers from the ${periodLabel.toLowerCase()}.`}</s-text>
          </s-stack>
        </s-section>
      ) : (
        <InsightBody result={result} />
      )}

      <s-section slot="aside" heading="Report" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            {insight && <s-text color="subdued">{`Created ${formatDateTime(insight.createdAt)}`}</s-text>}
            <s-text color="subdued">{`${usage.used} of ${usage.limit} AI reports used in the last 24 hours (${planLabel} plan).`}</s-text>
            {left === 0 && <s-text color="subdued">You can create more reports once the 24 hours have passed.</s-text>}
          </s-stack>
        </s-box>
      </s-section>

      <s-section slot="aside" heading="How it works" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-text color="subdued">Counts, ratings and NPS are calculated exactly from your saved answers.</s-text>
            <s-text color="subdued">{`AI groups the newest ${maxTexts} written answers into themes. Quotes are real customer answers.`}</s-text>
            <s-text color="subdued">Only answer texts are sent to the AI, never customer names, emails or order numbers.</s-text>
            <s-text color="subdued">AI can make mistakes, so check important points in your responses.</s-text>
          </s-stack>
        </s-box>
      </s-section>
    </s-page>
  );
}

function InsightBody({ result }) {
  const s = result.sentiment;
  const analysed = result.analysedTexts || 0;
  const share = (n) => (analysed ? pct(n / analysed) : "—");
  const maxTheme = Math.max(1, ...result.themes.map((t) => t.count));

  return (
    <>
      <s-section heading="Overview">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr 1fr, @container (inline-size > 360px) 1fr 1fr, 1fr" gap="base">
            <MetricCard label="Responses" icon="chat" value={String(result.responseCount)} help="in this report" />
            <MetricCard
              label="Written answers"
              icon="text-block"
              value={String(result.textCount)}
              help={result.textCount > analysed ? `newest ${analysed} analysed` : "all analysed"}
            />
            <MetricCard label="Positive" icon="smiley-happy" tone="success" value={s ? share(s.positive) : "—"} help={s ? `${s.positive} written answers` : "No written answers"} />
            <MetricCard label="Negative" icon="smiley-sad" tone="critical" value={s ? share(s.negative) : "—"} help={s ? `${s.negative} written answers` : "No written answers"} />
          </s-grid>
        </s-query-container>
      </s-section>

      {result.summary && (
        <s-section heading="Summary">
          <s-paragraph>{result.summary}</s-paragraph>
        </s-section>
      )}

      {result.themes.length > 0 && (
        <s-section heading="Top themes">
          <s-stack gap="base">
            {result.themes.map((theme) => {
              const badge = SENTIMENT_BADGE[theme.sentiment] ?? SENTIMENT_BADGE.neutral;
              return (
                <s-box key={theme.title} padding="base" border="base" borderRadius="base">
                  <s-stack gap="small-200">
                    <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                      <s-stack direction="inline" gap="small-200" alignItems="center">
                        <s-text type="strong">{theme.title}</s-text>
                        <s-badge tone={badge.tone}>{badge.label}</s-badge>
                      </s-stack>
                      <s-text color="subdued">{`${theme.count} answers · ${pct(theme.share)}`}</s-text>
                    </s-stack>
                    <s-progress value={theme.count} max={maxTheme} accessibilityLabel={`${theme.title} share`} />
                    {theme.description && <s-text color="subdued">{theme.description}</s-text>}
                    {theme.quotes.map((q, i) => (
                      <s-box key={i} padding="small-200" background="subdued" borderRadius="base">
                        <s-text>{`“${q}”`}</s-text>
                      </s-box>
                    ))}
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        </s-section>
      )}

      {result.actions.length > 0 && (
        <s-section heading="Suggested next steps">
          <s-stack gap="small-200">
            {result.actions.map((a, i) => (
              <s-grid key={i} gridTemplateColumns="auto 1fr" gap="small-200" alignItems="start">
                <s-icon type="check-circle" tone="success" />
                <s-stack gap="small-300">
                  <s-text type="strong">{a.title}</s-text>
                  {a.detail && <s-text color="subdued">{a.detail}</s-text>}
                </s-stack>
              </s-grid>
            ))}
          </s-stack>
        </s-section>
      )}

      {result.questions.length > 0 && (
        <s-section heading="Questions at a glance" padding="none">
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Question</s-table-header>
              <s-table-header format="numeric">Answers</s-table-header>
              <s-table-header>Result</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {result.questions.map((q) => (
                <s-table-row key={q.title}>
                  <s-table-cell>{q.title}</s-table-cell>
                  <s-table-cell>{String(q.total)}</s-table-cell>
                  <s-table-cell>{questionResult(q)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </>
  );
}

function questionResult(q) {
  if (q.kind === "rating") return q.average == null ? "—" : `${q.average} / 5 average`;
  if (q.kind === "nps") return q.score == null ? "—" : `NPS ${q.score} (${q.promoters} promoters, ${q.detractors} detractors)`;
  if (q.kind === "text") return "Written answers (see themes)";
  if (q.top?.length) return q.top.slice(0, 3).map((t) => `${t.option} ${pct(t.share)}`).join(" · ");
  return "—";
}
