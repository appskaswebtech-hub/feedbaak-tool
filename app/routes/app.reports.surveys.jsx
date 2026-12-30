// app/routes/app.visualize.jsx — Reports: what customers answered, per survey and question.
// Numbers are counted on the server (utils/reports.server.js). Only counts and answer texts
// reach the browser, never customer emails or order ids.

import { useEffect, useState } from "react";
import { json } from "@remix-run/node";
import { useLoaderData, useNavigate, useNavigation } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from "recharts";
import { authenticate } from "../shopify.server";
import { buildSurveyReport, buildTrend } from "../utils/reports.server";
import { PERIODS, periodStart } from "../utils/attribution";
import { Modal, DateField, Select, MetricCard, bool } from "../components/polaris";

const prisma = new PrismaClient();

const CUSTOM = "custom";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Chart colors (validated reference palette): one hue for single-series bars,
// blue <-> red with a gray midpoint for NPS (promoters / passives / detractors).
const COLOR = {
  bar: "#257de0",
  track: "#ebebeb",
  promoter: "#257de0",
  passive: "#b5b5b5",
  detractor: "#ec4647",
  grid: "#e3e3e3",
  axis: "#616161",
};

// "YYYY-MM-DD" (merchant's day) -> Date, using the browser's timezone offset in minutes
const localDay = (ymd, tzOffset, endOfDay = false) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  return new Date(utc + tzOffset * 60 * 1000);
};

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const url = new URL(request.url);

  const surveys = await prisma.survey.findMany({
    where: { shop },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, title: true,
      questions: {
        orderBy: { id: "asc" },
        select: {
          id: true, text: true, questionType: true, isTextBox: true, isConditional: true, isMultiChoice: true,
          answers: { orderBy: { id: "asc" }, select: { text: true, haveTextBox: true } },
        },
      },
    },
  });
  if (surveys.length === 0) return json({ empty: true });

  // Responses per survey title (all time), to order the picker and pick a default
  const counts = await prisma.apiProxyData.groupBy({
    by: ["surveyTitle"], where: { shop, surveyTitle: { in: surveys.map((s) => s.title) } }, _count: { _all: true },
  });
  const countByTitle = new Map(counts.map((c) => [c.surveyTitle, c._count._all]));
  const surveyOptions = surveys.map((s) => ({ id: s.id, title: s.title, total: countByTitle.get(s.title) ?? 0 }));

  const requestedId = Number(url.searchParams.get("survey"));
  const survey = surveys.find((s) => s.id === requestedId)
    ?? [...surveys].sort((a, b) => (countByTitle.get(b.title) ?? 0) - (countByTitle.get(a.title) ?? 0))[0];

  // Period: a preset, or a custom From/To in the merchant's timezone
  const tzOffset = Math.max(-840, Math.min(840, Number(url.searchParams.get("tz")) || 0));
  let period = url.searchParams.get("period") || "all";
  let start = null;
  let end = null;
  let from = url.searchParams.get("from") || "";
  let to = url.searchParams.get("to") || "";
  if (period === CUSTOM && (DATE_RE.test(from) || DATE_RE.test(to))) {
    start = DATE_RE.test(from) ? localDay(from, tzOffset) : null;
    end = DATE_RE.test(to) ? localDay(to, tzOffset, true) : null;
    if (start && end && end < start) [start, end, from, to] = [localDay(to, tzOffset), localDay(from, tzOffset, true), to, from];
  } else {
    period = PERIODS.some((p) => p.value === period) ? period : "all";
    start = periodStart(period);
    from = ""; to = "";
  }

  const rows = await prisma.apiProxyData.findMany({
    where: {
      shop,
      OR: [{ surveyTitle: survey.title }, { surveyTitle: null }],
      ...(start || end ? { createdAt: { ...(start ? { gte: start } : {}), ...(end ? { lte: end } : {}) } } : {}),
    },
    select: { answers: true, createdAt: true, surveyTitle: true },
    orderBy: { createdAt: "desc" },
  });

  const report = buildSurveyReport(survey, rows);
  const trend = buildTrend(report.dates, { start, end, tzOffset });

  return json({
    empty: false,
    surveys: surveyOptions,
    survey: { id: survey.id, title: survey.title },
    filters: { period, from, to },
    report: { responses: report.responses, lastResponseAt: report.lastResponseAt, questions: report.questions },
    trend,
  });
};

// ─── helpers ───
const pct = (share) => `${Math.round(share * 1000) / 10}%`;
const formatDate = (d) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const formatBucket = (ymd, unit) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (unit === "month") return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};
const npsLabel = (score) =>
  score == null ? "" : score >= 70 ? "Excellent" : score >= 30 ? "Great" : score >= 0 ? "Good" : "Needs work";
const KIND_LABEL = { choice: "Choice", yesno: "Yes / No", rating: "Star rating", nps: "NPS", text: "Written answer" };

// ─── PAGE ─────────────────────────────────────────────────────
export default function Reports() {
  const data = useLoaderData();
  const navigate = useNavigate();
  if (data.empty) {
    return (
      <s-page heading="Survey results">
        <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
        <s-section>
          <s-empty-state heading="No survey data yet">
            <s-icon slot="graphic" type="chart-vertical" />
            <s-text slot="subheading">Create a survey and collect responses to see charts here.</s-text>
            <s-button slot="primary-action" variant="primary" onClick={() => navigate("/app/analytics")}>Go to surveys</s-button>
          </s-empty-state>
        </s-section>
      </s-page>
    );
  }
  return <ReportView />;
}

function ReportView() {
  const { surveys, survey, filters, report, trend } = useLoaderData();
  const navigate = useNavigate();
  const navigation = useNavigation();
  const loading = navigation.state === "loading" && navigation.location?.pathname === "/app/reports/surveys";

  const [modalOpen, setModalOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(filters.from);
  const [draftTo, setDraftTo] = useState(filters.to);
  const [rangeError, setRangeError] = useState("");
  const [tz, setTz] = useState(0);
  useEffect(() => { setTz(new Date().getTimezoneOffset()); }, []);

  const go = (next) => {
    const params = new URLSearchParams({
      survey: String(next.survey ?? survey.id),
      period: next.period ?? filters.period,
      tz: String(new Date().getTimezoneOffset()),
    });
    const from = next.from ?? filters.from;
    const to = next.to ?? filters.to;
    if ((next.period ?? filters.period) === CUSTOM) {
      if (from) params.set("from", from);
      if (to) params.set("to", to);
    }
    navigate(`/app/reports/surveys?${params.toString()}`, { replace: true });
  };

  const openModal = () => { setDraftFrom(filters.from); setDraftTo(filters.to); setRangeError(""); setModalOpen(true); };
  const applyRange = () => {
    if (!draftFrom && !draftTo) { setRangeError("Choose a From or To date."); return; }
    if (draftFrom && draftTo && draftTo < draftFrom) { setRangeError("The end date must be after the start date."); return; }
    setModalOpen(false);
    go({ period: CUSTOM, from: draftFrom, to: draftTo });
  };
  const clearRange = () => { setModalOpen(false); go({ period: "all", from: "", to: "" }); };

  const periodOptions = [...PERIODS, ...(filters.period === CUSTOM ? [{ value: CUSTOM, label: "Custom range" }] : [])];
  const periodText = filters.period === CUSTOM
    ? `${filters.from ? formatDate(`${filters.from}T00:00:00`) : "First response"} – ${filters.to ? formatDate(`${filters.to}T00:00:00`) : "today"}`
    : PERIODS.find((p) => p.value === filters.period)?.label ?? "";

  const rating = report.questions.find((q) => q.kind === "rating" && q.average != null);
  const nps = report.questions.find((q) => q.kind === "nps" && q.score != null);
  const firstChoice = report.questions.find((q) => (q.kind === "choice" || q.kind === "yesno") && q.answered > 0);
  const topRow = firstChoice?.rows?.[0];

  return (
    <s-page heading="Survey results">
      <s-link slot="breadcrumb-actions" href="/app/reports">Analytics</s-link>
      <s-button slot="primary-action" variant="primary" icon="calendar" onClick={openModal}>Date range</s-button>
      <s-button slot="secondary-actions" onClick={() => navigate("/app/manage")}>Read responses</s-button>

      {filters.period === CUSTOM && (
        <s-banner tone="info" heading="Custom date range">
          {`Showing responses from ${periodText}.`}
          <s-button slot="secondary-actions" variant="secondary" onClick={clearRange}>Show all dates</s-button>
        </s-banner>
      )}

      <s-section>
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 520px) 1fr 1fr, 1fr" gap="base">
            <Select
              label="Survey"
              value={String(survey.id)}
              options={surveys.map((s) => ({ value: String(s.id), label: `${s.title} (${s.total} responses)` }))}
              disabled={bool(loading)}
              onChange={(id) => go({ survey: id })}
            />
            <Select
              label="Period"
              value={filters.period}
              options={periodOptions}
              disabled={bool(loading)}
              onChange={(p) => (p === CUSTOM ? openModal() : go({ period: p, from: "", to: "" }))}
            />
          </s-grid>
        </s-query-container>
      </s-section>

      <s-section heading="Overview">
        <s-query-container>
          <s-grid gridTemplateColumns="@container (inline-size > 640px) 1fr 1fr 1fr 1fr, @container (inline-size > 360px) 1fr 1fr, 1fr" gap="base">
            <MetricCard label="Responses" icon="chat" value={String(report.responses)} help={periodText} />
            <MetricCard
              label="Last response"
              icon="clock"
              value={report.lastResponseAt ? formatDate(report.lastResponseAt) : "—"}
              help={report.lastResponseAt ? "most recent answer" : "No answers yet"}
            />
            {rating ? (
              <MetricCard label="Average rating" icon="star" value={`${rating.average} / 5`} help={`${rating.answered} ratings`} />
            ) : (
              <MetricCard label="Top answer" icon="star" value={topRow && topRow.count ? topRow.label : "—"} help={topRow && topRow.count ? `${pct(topRow.share)} · ${firstChoice.text}` : "No answers yet"} />
            )}
            {nps ? (
              <MetricCard label="NPS" icon="chart-line" value={String(nps.score)} help={`${npsLabel(nps.score)} · ${nps.answered} answers`} />
            ) : (
              <MetricCard label="Questions" icon="list-bulleted" value={String(report.questions.length)} help="in this survey" />
            )}
          </s-grid>
        </s-query-container>
      </s-section>

      <s-section heading="Responses over time">
        {report.responses === 0 ? (
          <s-text color="subdued">No responses in this period.</s-text>
        ) : (
          <TrendChart trend={trend} />
        )}
      </s-section>

      {report.responses === 0 ? (
        <s-section>
          <s-stack gap="small-200" alignItems="start">
            <s-text type="strong">No answers in this period</s-text>
            <s-text color="subdued">Try a longer period, or check that the survey is turned on.</s-text>
            {filters.period !== "all" && <s-button onClick={() => go({ period: "all", from: "", to: "" })}>Show all time</s-button>}
          </s-stack>
        </s-section>
      ) : (
        report.questions.map((q, i) => <QuestionCard key={q.id} index={i + 1} question={q} />)
      )}

      <s-section slot="aside" heading="How to read this" padding="none">
        <s-box padding="base" background="base" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-text color="subdued">Shares are out of the customers who answered that question.</s-text>
            <s-text color="subdued">On multiple-choice questions customers can pick several answers, so shares can add up to more than 100%.</s-text>
            <s-text color="subdued">NPS = % promoters (9–10) minus % detractors (0–6). It runs from −100 to +100.</s-text>
          </s-stack>
        </s-box>
      </s-section>

      <Modal
        id="date-range-modal"
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        heading="Select date range"
        primaryAction={{ content: "Apply filter", onAction: applyRange }}
        secondaryActions={[{ content: "Clear and reset", onAction: clearRange }]}
      >
        <s-stack gap="base">
          <s-paragraph color="subdued">Reports only count responses submitted in this range. Leave "From" empty to start at the first response.</s-paragraph>
          {rangeError && <s-banner tone="critical">{rangeError}</s-banner>}
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 480px) 1fr 1fr, 1fr" gap="base">
              <DateField label="From" value={draftFrom} onChange={(v) => { setDraftFrom(v); setRangeError(""); }} />
              <DateField label="To" value={draftTo} onChange={(v) => { setDraftTo(v); setRangeError(""); }} />
            </s-grid>
          </s-query-container>
          {tz !== 0 && <s-text color="subdued">Dates use your computer&apos;s time zone.</s-text>}
        </s-stack>
      </Modal>
    </s-page>
  );
}

// ─── Responses over time (single series bars, hover tooltip) ───
function TrendChart({ trend }) {
  const unitLabel = trend.unit === "day" ? "Day" : trend.unit === "week" ? "Week of" : "Month";
  const data = trend.points.map((p) => ({ ...p, label: formatBucket(p.date, trend.unit) }));
  return (
    <s-stack gap="small-200">
      <div style={{ width: "100%", height: 220 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={COLOR.grid} />
            <XAxis dataKey="label" tick={{ fontSize: 12, fill: COLOR.axis }} tickLine={false} axisLine={{ stroke: COLOR.grid }} minTickGap={24} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: COLOR.axis }} tickLine={false} axisLine={false} width={40} />
            <Tooltip
              cursor={{ fill: "rgba(0,0,0,0.04)" }}
              formatter={(value) => [`${value} ${value === 1 ? "response" : "responses"}`, ""]}
              labelFormatter={(label) => `${unitLabel} ${label}`}
              separator=""
            />
            <Bar dataKey="count" fill={COLOR.bar} radius={[4, 4, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <s-text color="subdued">{`Responses per ${trend.unit}. Hover a bar to see the number.`}</s-text>
    </s-stack>
  );
}

// ─── One question ───
function QuestionCard({ index, question: q }) {
  return (
    <s-section>
      <s-stack gap="base">
        <s-stack gap="small-300">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-text color="subdued">{`Question ${index}`}</s-text>
            <s-badge>{KIND_LABEL[q.kind]}</s-badge>
          </s-stack>
          <s-heading>{q.text}</s-heading>
          <s-text color="subdued">{`${q.answered} ${q.answered === 1 ? "customer" : "customers"} answered`}</s-text>
        </s-stack>
        {q.answered === 0 ? (
          <s-text color="subdued">No answers to this question in this period.</s-text>
        ) : q.kind === "rating" ? (
          <RatingResult q={q} />
        ) : q.kind === "nps" ? (
          <NpsResult q={q} />
        ) : q.kind === "text" ? (
          <TextResult texts={q.texts} />
        ) : (
          <ChoiceResult q={q} />
        )}
      </s-stack>
    </s-section>
  );
}

// Meter row: name and figure on top, a bar underneath (reads well at any width)
function MeterRow({ label, count, share, max, highlight }) {
  const width = max > 0 ? Math.max(count > 0 ? 2 : 0, (count / max) * 100) : 0;
  return (
    <div title={`${label}: ${count} (${pct(share)})`}>
      <s-stack gap="small-300">
        <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
          <s-text type={highlight ? "strong" : undefined}>{label}</s-text>
          <s-text color="subdued">{`${count} · ${pct(share)}`}</s-text>
        </s-stack>
        <div style={{ height: 10, borderRadius: 4, background: COLOR.track, overflow: "hidden" }}>
          <div style={{ width: `${width}%`, height: "100%", borderRadius: 4, background: COLOR.bar }} />
        </div>
      </s-stack>
    </div>
  );
}

function ChoiceResult({ q }) {
  const max = Math.max(0, ...q.rows.map((r) => r.count));
  const top = q.rows[0];
  return (
    <s-stack gap="base">
      {top && top.count > 0 && (
        <s-text>
          <s-text type="strong">{top.label}</s-text>
          {` is the top answer, chosen by ${pct(top.share)} of customers.`}
        </s-text>
      )}
      <s-stack gap="small-200">
        {q.rows.map((r, i) => (
          <MeterRow key={r.label} label={r.label} count={r.count} share={r.share} max={max} highlight={i === 0 && r.count > 0} />
        ))}
      </s-stack>
      {q.isMultiChoice && <s-text color="subdued">Customers could pick more than one answer.</s-text>}
      {q.otherTexts?.length > 0 && (
        <s-stack gap="small-200">
          <s-text type="strong">What customers wrote under “Other”</s-text>
          <TextResult texts={q.otherTexts} />
        </s-stack>
      )}
    </s-stack>
  );
}

function RatingResult({ q }) {
  const max = Math.max(0, ...q.rows.map((r) => r.count));
  const full = Math.round(q.average ?? 0);
  return (
    <s-query-container>
      <s-grid gridTemplateColumns="@container (inline-size > 560px) 200px 1fr, 1fr" gap="large" alignItems="center">
        <s-stack gap="small-200">
          <s-heading>{`${q.average} out of 5`}</s-heading>
          <div aria-hidden="true" style={{ fontSize: 22, letterSpacing: 2, color: "#f2a600" }}>
            {"★".repeat(full)}<span style={{ color: COLOR.track }}>{"★".repeat(5 - full)}</span>
          </div>
          <s-text color="subdued">{`Average of ${q.answered} ratings`}</s-text>
        </s-stack>
        <s-stack gap="small-200">
          {q.rows.map((r) => <MeterRow key={r.label} label={r.label} count={r.count} share={r.share} max={max} />)}
        </s-stack>
      </s-grid>
    </s-query-container>
  );
}

function NpsResult({ q }) {
  const total = q.answered || 1;
  const groups = [
    { key: "detractor", label: "Detractors (0–6)", count: q.detractors, color: COLOR.detractor },
    { key: "passive", label: "Passives (7–8)", count: q.passives, color: COLOR.passive },
    { key: "promoter", label: "Promoters (9–10)", count: q.promoters, color: COLOR.promoter },
  ];
  const colorFor = (score) => (score >= 9 ? COLOR.promoter : score >= 7 ? COLOR.passive : COLOR.detractor);
  return (
    <s-stack gap="base">
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <s-heading>{`NPS ${q.score > 0 ? "+" : ""}${q.score}`}</s-heading>
        <s-badge tone={q.score >= 30 ? "success" : q.score >= 0 ? "info" : "critical"}>{npsLabel(q.score)}</s-badge>
      </s-stack>

      {/* One whole split into three parts: a segmented bar with the share printed on each part */}
      <div style={{ display: "flex", gap: 2, height: 28, borderRadius: 4, overflow: "hidden" }} role="img"
        aria-label={groups.map((g) => `${g.label}: ${pct(g.count / total)}`).join(", ")}>
        {groups.filter((g) => g.count > 0).map((g) => (
          <div key={g.key} title={`${g.label}: ${g.count} (${pct(g.count / total)})`}
            style={{ flex: g.count, background: g.color, color: g.key === "passive" ? "#303030" : "#ffffff", fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}>
            {g.count / total >= 0.08 ? pct(g.count / total) : ""}
          </div>
        ))}
      </div>
      <s-stack direction="inline" gap="base">
        {groups.map((g) => (
          <s-stack key={g.key} direction="inline" gap="small-300" alignItems="center">
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: g.color, display: "inline-block" }} />
            <s-text color="subdued">{`${g.label}: ${g.count}`}</s-text>
          </s-stack>
        ))}
      </s-stack>

      <div style={{ width: "100%", height: 180 }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={q.distribution} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barCategoryGap={2}>
            <CartesianGrid vertical={false} stroke={COLOR.grid} />
            <XAxis dataKey="score" tick={{ fontSize: 12, fill: COLOR.axis }} tickLine={false} axisLine={{ stroke: COLOR.grid }} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: COLOR.axis }} tickLine={false} axisLine={false} width={40} />
            <Tooltip cursor={{ fill: "rgba(0,0,0,0.04)" }} formatter={(v) => [`${v} ${v === 1 ? "customer" : "customers"}`, ""]} labelFormatter={(s) => `Score ${s}`} separator="" />
            <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={36}>
              {q.distribution.map((d) => <Cell key={d.score} fill={colorFor(d.score)} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </s-stack>
  );
}

function TextResult({ texts }) {
  if (!texts?.length) return <s-text color="subdued">No written answers yet.</s-text>;
  return (
    <s-stack gap="small-200">
      {texts.map((t, i) => (
        <s-box key={i} padding="small-200" background="subdued" borderRadius="base">
          <s-stack direction="inline" gap="small-200" alignItems="start" justifyContent="space-between">
            <s-text>{`“${t.text}”`}</s-text>
            <s-text color="subdued">{formatDate(t.at)}</s-text>
          </s-stack>
        </s-box>
      ))}
    </s-stack>
  );
}
