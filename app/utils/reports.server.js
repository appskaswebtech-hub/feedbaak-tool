// app/utils/reports.server.js — numbers for the Reports page, counted on the server.
// Reads Survey/Question/Answer rows and ApiProxyData.answers JSON; never changes data.
// Only counts and answer texts leave the server (no emails, no order ids).

import { parseAnswer } from "./attribution";

const norm = (s) => String(s ?? "").trim().toLowerCase();
const safeParse = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
const isInt = (s) => /^\d{1,2}$/.test(String(s ?? "").trim());
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TEXTS = 10;

export const questionKind = (q) =>
  q.questionType === "rating" ? "rating"
  : q.questionType === "nps" ? "nps"
  : q.isTextBox ? "text"
  : q.isConditional ? "yesno"
  : "choice";

/**
 * Does a response row belong to this survey?
 * Rows carry the survey title; old rows without one count when they answer one of its questions.
 */
function belongs(row, survey, keys, entries) {
  if (row.surveyTitle) return row.surveyTitle === survey.title;
  return entries.some((e) => keys.has(norm(e.questionTitle)));
}

/**
 * Per-question results for one survey.
 * survey: { title, questions: [{ id, text, questionType, isTextBox, isConditional, isMultiChoice, answers: [{ text, haveTextBox }] }] }
 * rows:   ApiProxyData rows { answers, createdAt, surveyTitle }, newest first, already limited to the period.
 */
export function buildSurveyReport(survey, rows) {
  const questions = (survey.questions ?? []).map((q) => ({
    id: q.id,
    text: q.text,
    key: norm(q.text),
    kind: questionKind(q),
    isMultiChoice: !!q.isMultiChoice,
    options: (q.answers ?? []).map((a) => ({ text: a.text, haveTextBox: !!a.haveTextBox })),
    values: [],
  }));
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const keys = new Set(byKey.keys());

  const dates = [];
  for (const row of rows ?? []) {
    const entries = safeParse(row.answers).filter((e) => e && e.questionTitle);
    if (!entries.length || !belongs(row, survey, keys, entries)) continue;
    dates.push(new Date(row.createdAt));
    const seen = new Set();
    for (const e of entries) {
      const q = byKey.get(norm(e.questionTitle));
      const value = String(e.answer ?? "").trim();
      if (!q || !value || seen.has(q.key)) continue; // one answer per question per response
      seen.add(q.key);
      q.values.push({ value, at: row.createdAt });
    }
  }

  return {
    responses: dates.length,
    lastResponseAt: dates.length ? dates[0] : null,
    dates,
    questions: questions.map(summarizeQuestion),
  };
}

function summarizeQuestion(q) {
  const answered = q.values.length;
  const base = { id: q.id, text: q.text, kind: q.kind, answered, isMultiChoice: q.isMultiChoice };

  if (q.kind === "rating") {
    const nums = q.values.map((v) => v.value).filter(isInt).map(Number).filter((n) => n >= 1 && n <= 5);
    const rows = [5, 4, 3, 2, 1].map((star) => {
      const count = nums.filter((n) => n === star).length;
      return { label: `${star} star${star === 1 ? "" : "s"}`, count, share: nums.length ? count / nums.length : 0 };
    });
    const average = nums.length ? Math.round((nums.reduce((s, n) => s + n, 0) / nums.length) * 10) / 10 : null;
    return { ...base, answered: nums.length, average, rows };
  }

  if (q.kind === "nps") {
    const nums = q.values.map((v) => v.value).filter(isInt).map(Number).filter((n) => n >= 0 && n <= 10);
    const promoters = nums.filter((n) => n >= 9).length;
    const detractors = nums.filter((n) => n <= 6).length;
    const passives = nums.length - promoters - detractors;
    const distribution = Array.from({ length: 11 }, (_, score) => ({ score, count: nums.filter((n) => n === score).length }));
    const score = nums.length ? Math.round(((promoters - detractors) / nums.length) * 100) : null;
    return { ...base, answered: nums.length, score, promoters, passives, detractors, distribution };
  }

  if (q.kind === "text") {
    const texts = q.values.slice(0, MAX_TEXTS).map((v) => ({ text: v.value.slice(0, 500), at: v.at }));
    return { ...base, texts };
  }

  // choice / yes-no: every option is listed, also with zero answers; "Other" texts kept
  const counts = new Map(q.options.map((o) => [o.text, 0]));
  const otherTexts = [];
  for (const v of q.values) {
    const { channels, otherText } = parseAnswer(v.value, { options: q.options, isMultiChoice: q.isMultiChoice });
    for (const c of channels) counts.set(c, (counts.get(c) ?? 0) + 1);
    if (otherText && otherTexts.length < MAX_TEXTS) otherTexts.push({ text: otherText.slice(0, 300), at: v.at });
  }
  const rows = [...counts.entries()]
    .map(([label, count]) => ({ label, count, share: answered ? count / answered : 0 }))
    .sort((a, b) => b.count - a.count);
  return { ...base, rows, otherTexts };
}

/**
 * Responses over time, zero-filled. Day buckets up to ~3 months, then weeks, then months.
 * tzOffset: the browser's getTimezoneOffset() in minutes, so days match the merchant's calendar.
 */
export function buildTrend(dates, { start, end, tzOffset = 0 }) {
  if (!dates.length) return { unit: "day", points: [] };
  const shift = (d) => new Date(d.getTime() - tzOffset * 60 * 1000); // to local wall time, read with UTC getters
  const first = start ? shift(start) : shift(new Date(Math.min(...dates.map((d) => d.getTime()))));
  const last = shift(end ?? new Date());
  const spanDays = Math.max(1, Math.round((last - first) / DAY_MS));
  const unit = spanDays <= 92 ? "day" : spanDays <= 730 ? "week" : "month";

  const bucketStart = (d) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    if (unit === "week") x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); // Monday
    if (unit === "month") x.setUTCDate(1);
    return x;
  };
  const next = (d) => {
    const x = new Date(d);
    if (unit === "day") x.setUTCDate(x.getUTCDate() + 1);
    else if (unit === "week") x.setUTCDate(x.getUTCDate() + 7);
    else x.setUTCMonth(x.getUTCMonth() + 1);
    return x;
  };

  const counts = new Map();
  for (const d of dates) {
    const k = bucketStart(shift(d)).toISOString().slice(0, 10);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const points = [];
  for (let b = bucketStart(first); b <= last && points.length < 400; b = next(b)) {
    const k = b.toISOString().slice(0, 10);
    points.push({ date: k, count: counts.get(k) ?? 0 });
  }
  return { unit, points };
}
