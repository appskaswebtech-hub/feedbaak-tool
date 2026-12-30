// Automations: survey answers as order / customer tags, and the Shopify Flow "Survey completed" trigger.
// Pure functions (no network, no DB): the Automations page uses them for its preview, the server
// uses them for the real tags and the Flow payload, and the tests call them directly.
//
// Docs: tagsAdd https://shopify.dev/docs/api/admin-graphql/latest/mutations/tagsAdd
//       Flow triggers https://shopify.dev/docs/apps/build/flow/triggers/reference

import { parseAnswer } from "./attribution";
import { formatAnswers } from "./klaviyo";

export const DEFAULT_TAG_PREFIX = "Survey";
// Optional scopes a merchant grants on the Automations page before tags can be written
export const TAG_SCOPES = { orders: "write_orders", customers: "write_customers", readCustomers: "read_customers" };

/** Scopes the chosen tag settings need (reading the order's customer needs read_customers). */
export function scopesForTags({ tagOrders, tagCustomers }) {
  return [
    tagOrders && TAG_SCOPES.orders,
    tagCustomers && TAG_SCOPES.customers,
    tagCustomers && TAG_SCOPES.readCustomers,
  ].filter(Boolean);
}
export const MAX_PREFIX_LENGTH = 20;
export const MAX_TAGS_PER_RESPONSE = 10;
const MAX_TAG_LENGTH = 40;

// Must match `handle` in extensions/flow-survey-completed/shopify.extension.toml
export const FLOW_TRIGGER_HANDLE = "survey-completed";
const MAX_FLOW_TEXT = 2000; // per text field; Flow's limit is 50,000 bytes for the whole payload

// Same question-text test as the Attribution page
const ATTRIBUTION_PATTERN = /(hear|heard|find|found|learn|learned|discover|discovered)\s+(about\s+)?(us|this store|our store|our brand)|referr|how did you (hear|find|discover)/i;

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const clip = (s, max) => Array.from(String(s ?? "")).slice(0, max).join("");

/** A tag can't hold a comma (tagsAdd splits on commas); spaces are collapsed and the length capped. */
function cleanTag(s) {
  return clip(String(s ?? "").replace(/[,\r\n\t]+/g, " ").replace(/\s+/g, " ").trim(), MAX_TAG_LENGTH).trim();
}

/** The merchant's tag prefix, cleaned: no commas or colons, at most 20 characters, "Survey" when empty. */
export function cleanPrefix(raw) {
  const value = clip(String(raw ?? "").replace(/[,:\r\n\t]+/g, " ").replace(/\s+/g, " ").trim(), MAX_PREFIX_LENGTH).trim();
  return value || DEFAULT_TAG_PREFIX;
}

// Happy / unhappy customer, shared by the tags, the Flow trigger and the Automations page.
// Unhappy: a star rating of 1-2 or an NPS score of 0-6. Happy: a star rating of 4-5 or an NPS score
// of 9-10. When the answers disagree (5 stars but NPS 3), unhappy wins, so nobody who needs help is missed.
export const LOW_RATING_MAX = 2;
export const HAPPY_RATING_MIN = 4;
export const HAPPY_TAG = "Happy customer";
export const UNHAPPY_TAG = "Unhappy customer";

/** "happy" | "unhappy" | "" from a 1-5 star rating and a 0-10 NPS score (null when not asked). */
export function customerMood({ rating = null, nps = null } = {}) {
  const r = Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null;
  const n = Number.isInteger(nps) && nps >= 0 && nps <= 10 ? nps : null;
  if ((r !== null && r <= LOW_RATING_MAX) || (n !== null && n <= 6)) return "unhappy";
  if ((r !== null && r >= HAPPY_RATING_MIN) || (n !== null && n >= 9)) return "happy";
  return "";
}

/** NPS group for a 0-10 score */
export function npsGroup(score) {
  const n = Number(score);
  if (!Number.isFinite(n)) return "";
  if (n >= 9) return "promoter";
  if (n >= 7) return "passive";
  return "detractor";
}

const findQuestion = (questions, title) => (questions ?? []).find((q) => norm(q.text) === norm(title));
const isChoice = (q) => q && !q.isTextBox && !q.isConditional && !q.questionType && (q.answers?.length ?? 0) > 0;

/** The first star rating (1-5) and NPS score (0-10) in a response, or null when not answered. */
export function scoresOf(answers, questions) {
  let rating = null;
  let nps = null;
  for (const a of Array.isArray(answers) ? answers : []) {
    const q = findQuestion(questions, a?.questionTitle);
    const raw = String(a?.answer ?? "").trim();
    if (!q || raw === "") continue;
    const n = Number(raw);
    if (rating === null && q.questionType === "rating" && Number.isInteger(n) && n >= 1 && n <= 5) rating = n;
    if (nps === null && q.questionType === "nps" && Number.isInteger(n) && n >= 0 && n <= 10) nps = n;
  }
  return { rating, nps };
}

/** "2 out of 5 stars, NPS 4 out of 10 (detractor)": readable in a Flow email. "" when neither was asked. */
export function ratingSummary({ rating = null, nps = null } = {}) {
  const parts = [];
  if (rating !== null) parts.push(`${rating} out of 5 star${rating === 1 ? "" : "s"}`);
  if (nps !== null) parts.push(`NPS ${nps} out of 10 (${npsGroup(nps)})`);
  return parts.join(", ");
}

/**
 * Tags for one finished survey response.
 *  answers:   stored answers [{ questionTitle, answer }]
 *  questions: the survey's questions with their answer options
 *  prefix:    the merchant's prefix ("Survey" -> "Survey: Instagram")
 * Choice answers give one tag per chosen option (only options the merchant created, so customers
 * can't put their own text into tags; "Other" text is never used). Star ratings give "N stars",
 * NPS gives "NPS promoter|passive|detractor", and a star rating or NPS score also gives
 * "Happy customer" or "Unhappy customer" (see customerMood). Text and yes/no answers give no tags.
 */
export function buildAnswerTags({ answers, questions, prefix }) {
  const p = cleanPrefix(prefix);
  const tags = [];
  const seen = new Set();
  const add = (value) => {
    const tag = cleanTag(`${p}: ${value}`);
    if (!tag || seen.has(tag.toLowerCase()) || tags.length >= MAX_TAGS_PER_RESPONSE) return;
    seen.add(tag.toLowerCase());
    tags.push(tag);
  };

  // First, so the 10-tag cap never drops it: it is the tag merchants filter on most
  const mood = customerMood(scoresOf(answers, questions));
  if (mood) add(mood === "happy" ? HAPPY_TAG : UNHAPPY_TAG);

  for (const a of Array.isArray(answers) ? answers : []) {
    const q = findQuestion(questions, a?.questionTitle);
    const raw = String(a?.answer ?? "").trim();
    if (!q || !raw) continue;

    if (q.questionType === "rating") {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= 5) add(`${n} star${n === 1 ? "" : "s"}`);
      continue;
    }
    if (q.questionType === "nps") {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0 && n <= 10) add(`NPS ${npsGroup(n)}`);
      continue;
    }
    if (!isChoice(q)) continue;

    const options = q.answers.map((o) => ({ text: o.text, haveTextBox: !!o.haveTextBox }));
    const { channels } = parseAnswer(raw, { isMultiChoice: !!q.isMultiChoice, options });
    const otherLabel = options.find((o) => o.haveTextBox)?.text || "Other";
    for (const channel of channels) {
      const known = options.find((o) => norm(o.text) === norm(channel));
      if (known) add(known.text);
      else if (norm(channel) === norm(otherLabel)) add(otherLabel);
    }
  }
  return tags;
}

/**
 * Example tags for the Automations page: built from the shop's real surveys, so the merchant sees
 * the tags their own questions will create. Returns up to `limit` tags.
 */
export function exampleTags({ surveys, prefix, limit = 6 }) {
  const fake = [];
  for (const survey of surveys ?? []) {
    for (const q of survey.questions ?? []) {
      if (q.questionType === "rating") fake.push({ q, answer: "5" }, { q, answer: "2" });
      else if (q.questionType === "nps") fake.push({ q, answer: "9" }, { q, answer: "3" });
      else if (isChoice(q)) q.answers.slice(0, 2).filter((o) => !o.haveTextBox).forEach((o) => fake.push({ q, answer: o.text }));
    }
  }
  const tags = [];
  for (const { q, answer } of fake) {
    for (const tag of buildAnswerTags({ answers: [{ questionTitle: q.text, answer }], questions: [q], prefix })) {
      if (!tags.includes(tag) && tags.length < limit) tags.push(tag);
    }
  }
  const p = cleanPrefix(prefix);
  return tags.length > 0 ? tags : [`${p}: Instagram`, `${p}: 5 stars`, `${p}: ${HAPPY_TAG}`];
}

/**
 * The flowTriggerReceive payload for one finished response.
 * Every field of the trigger must be in every payload, so missing values are "", 0 or false.
 *  orderId:  numeric order id (Flow's order_reference takes the legacy id, not the GID)
 *  record:   ApiProxyData row ({ surveyTitle, discountCode, answers })
 *  questions: the survey's questions with their answer options
 */
export function buildFlowPayload({ orderId, record, questions }) {
  let stored = [];
  try { stored = JSON.parse(record?.answers || "[]"); } catch (_) { stored = []; }
  const formatted = formatAnswers(stored, questions ?? []);

  const lines = formatted.map(({ name, value, other }) => {
    const v = Array.isArray(value) ? value.join(", ") : String(value);
    return `${name}: ${v}${other ? ` (${other})` : ""}`;
  });

  let channel = "";
  for (const a of stored) {
    const q = findQuestion(questions, a?.questionTitle);
    if (!q) continue;
    const raw = String(a?.answer ?? "").trim();
    if (!channel && isChoice(q) && ATTRIBUTION_PATTERN.test(q.text)) {
      const options = q.answers.map((o) => ({ text: o.text, haveTextBox: !!o.haveTextBox }));
      channel = parseAnswer(raw, { isMultiChoice: !!q.isMultiChoice, options }).channels.join(", ");
    }
  }
  const scores = scoresOf(stored, questions);
  const mood = customerMood(scores);

  return {
    order_id: Number(orderId),
    "Survey title": clip(record?.surveyTitle || "", 255),
    "Answers": clip(lines.join(" | "), MAX_FLOW_TEXT),
    "Marketing channel": clip(channel, 255),
    "Star rating": scores.rating ?? 0,
    "NPS group": scores.nps === null ? "" : npsGroup(scores.nps),
    "Discount code": clip(record?.discountCode || "", 255),
    "Happy customer": mood === "happy",
    "Unhappy customer": mood === "unhappy",
    "Rating summary": ratingSummary(scores),
  };
}

// Fields added after the first release of the trigger. If Flow still has the older trigger (the app
// version with the new fields is not released yet) and refuses them, the server sends the payload
// again without them, so workflows keep running during the switch.
export const NEW_FLOW_FIELDS = ["Happy customer", "Unhappy customer", "Rating summary"];
export function withoutNewFlowFields(payload) {
  const copy = { ...payload };
  for (const key of NEW_FLOW_FIELDS) delete copy[key];
  return copy;
}
