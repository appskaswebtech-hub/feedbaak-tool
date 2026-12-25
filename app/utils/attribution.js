// Marketing attribution helpers ("How did you hear about us?").
// Pure functions, used by the Attribution page loader and the Home loader.
// They only read existing data: Survey/Question/Answer rows and ApiProxyData.answers JSON.

// Question texts that look like an attribution question
const ATTRIBUTION_PATTERN = /(hear|heard|find|found|learn|learned|discover|discovered)\s+(about\s+)?(us|this store|our store|our brand)|referr|how did you (hear|find|discover)/i;

const norm = (s) => String(s ?? "").trim().toLowerCase();

const isChoiceQuestion = (q) =>
  !q.isTextBox && !q.isConditional && !q.questionType && (q.answers?.length ?? 0) > 0;

/**
 * Choice questions across the shop's surveys, grouped by question text.
 * Returns [{ key, text, surveys: [title], options: [{ text, haveTextBox }], isMultiChoice, suggested }]
 */
export function listChoiceQuestions(surveys) {
  const byKey = new Map();
  for (const survey of surveys ?? []) {
    for (const q of survey.questions ?? []) {
      if (!isChoiceQuestion(q)) continue;
      const key = norm(q.text);
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          text: q.text.trim(),
          surveys: [],
          options: [],
          isMultiChoice: false,
          suggested: ATTRIBUTION_PATTERN.test(q.text),
        });
      }
      const entry = byKey.get(key);
      if (!entry.surveys.includes(survey.title)) entry.surveys.push(survey.title);
      if (q.isMultiChoice) entry.isMultiChoice = true;
      for (const a of q.answers ?? []) {
        if (!entry.options.some((o) => norm(o.text) === norm(a.text))) {
          entry.options.push({ text: a.text, haveTextBox: !!a.haveTextBox });
        }
      }
    }
  }
  // Attribution-looking questions first
  return [...byKey.values()].sort((a, b) => Number(b.suggested) - Number(a.suggested));
}

/** The question to analyse: the requested one if it exists, else the best guess. */
export function pickQuestion(questions, requestedKey) {
  if (!questions?.length) return null;
  if (requestedKey) {
    const found = questions.find((q) => q.key === norm(requestedKey));
    if (found) return found;
  }
  return questions.find((q) => q.suggested) ?? questions[0];
}

/**
 * Split a stored answer string into channels and an optional "Other" text.
 * Stored formats (checkout + storefront): "Option", "other(text)", "A,B,other(text)".
 */
export function parseAnswer(raw, question) {
  let rest = String(raw ?? "").trim();
  let otherText = null;

  const idx = rest.toLowerCase().indexOf("other(");
  if (idx !== -1 && rest.endsWith(")")) {
    otherText = rest.slice(idx + 6, -1).trim();
    rest = rest.slice(0, idx).replace(/,\s*$/, "").trim();
  }

  const textBoxOption = question.options.find((o) => o.haveTextBox);
  const otherLabel = textBoxOption?.text || "Other";
  const channels = [];

  if (rest) {
    if (question.isMultiChoice) {
      // Match known options first (an option text may itself contain a comma)
      let remaining = `,${rest},`;
      const known = [...question.options].sort((a, b) => b.text.length - a.text.length);
      for (const o of known) {
        const token = `,${o.text},`;
        if (remaining.toLowerCase().includes(token.toLowerCase())) {
          channels.push(o.text);
          const at = remaining.toLowerCase().indexOf(token.toLowerCase());
          remaining = remaining.slice(0, at) + "," + remaining.slice(at + token.length);
        }
      }
      remaining.split(",").map((s) => s.trim()).filter(Boolean).forEach((s) => channels.push(s));
    } else {
      const match = question.options.find((o) => norm(o.text) === norm(rest));
      channels.push(match ? match.text : rest);
    }
  }

  if (otherText !== null && !channels.some((c) => norm(c) === norm(otherLabel))) {
    channels.push(otherLabel);
  }

  return { channels, otherText: otherText || null };
}

const safeParse = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch (_) { return []; } };

/**
 * Responses to the chosen question, one per order (the newest wins, duplicates are dropped).
 * feedbacks: ApiProxyData rows, newest first.
 * Returns [{ orderId, createdAt, channels, otherText }]
 */
export function collectResponses(feedbacks, question) {
  const seenOrders = new Set();
  const out = [];
  for (const f of feedbacks ?? []) {
    const entry = safeParse(f.answers).find((a) => a && norm(a.questionTitle) === question.key);
    if (!entry || entry.answer == null || String(entry.answer).trim() === "") continue;

    const orderId = /^\d+$/.test(String(f.orderId ?? "")) ? String(f.orderId) : null;
    if (orderId) {
      if (seenOrders.has(orderId)) continue;
      seenOrders.add(orderId);
    }

    const { channels, otherText } = parseAnswer(entry.answer, question);
    if (!channels.length) continue;
    out.push({ orderId, createdAt: f.createdAt, channels, otherText });
  }
  return out;
}

/**
 * Per-channel totals. orderTotals: Map(orderId -> amount) or null when revenue is unavailable.
 * Every option of the question is listed, even with zero responses.
 */
export function summarize(responses, question, orderTotals = null) {
  const rows = new Map();
  const ensure = (name) => {
    const key = norm(name);
    if (!rows.has(key)) rows.set(key, { channel: name, responses: 0, orders: 0, revenue: 0 });
    return rows.get(key);
  };
  question.options.forEach((o) => ensure(o.text));

  for (const r of responses) {
    const amount = orderTotals && r.orderId ? orderTotals.get(r.orderId) : undefined;
    for (const c of r.channels) {
      const row = ensure(c);
      row.responses += 1;
      if (amount !== undefined) { row.orders += 1; row.revenue += amount; }
    }
  }

  const total = responses.length;
  const list = [...rows.values()]
    .map((row) => ({
      ...row,
      share: total ? row.responses / total : 0,
      avgOrderValue: row.orders ? row.revenue / row.orders : null,
    }))
    .sort((a, b) => b.responses - a.responses || a.channel.localeCompare(b.channel));

  return { total, rows: list, top: list[0]?.responses ? list[0] : null };
}

export const PERIODS = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
  { value: "all", label: "All time" },
];

/** Start date for a period value, or null for "all". */
export function periodStart(period, now = new Date()) {
  const days = Number(period);
  if (!Number.isFinite(days) || days <= 0) return null;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}
