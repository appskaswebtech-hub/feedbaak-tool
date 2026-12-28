// Klaviyo event payloads for survey responses. Pure functions (no network, no DB) so they can be tested.
//
// Follows Klaviyo's guide for quiz and survey platforms
// (https://developers.klaviyo.com/en/docs/guide_to_integrating_a_quiz_and_survey_platform):
// - one event per finished survey, Title Case property names, no $value;
// - each answer is also written as a top-level custom profile property named after the question,
//   multi-select answers as lists, dates in ISO 8601 UTC;
// - integration meta properties carry the app prefix ("Feedback Tool ...").
// Writing a profile or an event is NOT marketing consent: nobody gets subscribed.

import { parseAnswer } from "./attribution";

export const SURVEY_METRIC = "Feedback Survey Submitted";
export const TEST_METRIC = "Feedback Survey Test";

const MAX_NAME = 100;      // property names: question texts are shortened to this
const MAX_VALUE = 2000;    // text answers
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const clip = (s, max) => Array.from(String(s ?? "").replace(/\s+/g, " ").trim()).slice(0, max).join("");

/** "other(text)" -> "text"; anything else unchanged */
function unwrapOther(raw) {
  const m = /^other\(([\s\S]*)\)$/i.exec(String(raw).trim());
  return m ? m[1].trim() : String(raw).trim();
}

/**
 * Stored answers -> [{ name, value, other }].
 *  answers:   [{ questionTitle, answer }] as saved in ApiProxyData.answers
 *  questions: the survey's questions with their answer options ({ text, isMultiChoice, isTextBox, questionType, answers: [{ text, haveTextBox }] })
 * Choice answers become the option labels (a list for multiple choice), with any "Other" text in `other`.
 * Ratings and NPS become numbers. Text answers stay text.
 */
export function formatAnswers(answers, questions = []) {
  const out = [];
  for (const a of Array.isArray(answers) ? answers : []) {
    const name = clip(a?.questionTitle, MAX_NAME);
    const raw = String(a?.answer ?? "").trim();
    if (!name || !raw) continue;

    const q = questions.find((x) => norm(x.text) === norm(a.questionTitle));
    let value;
    let other = null;
    if (q && (q.questionType === "rating" || q.questionType === "nps")) {
      const n = Number(raw);
      value = Number.isFinite(n) ? n : clip(raw, MAX_VALUE);
    } else if (q && !q.isTextBox && Array.isArray(q.answers) && q.answers.length > 0) {
      const options = q.answers.map((o) => ({ text: o.text, haveTextBox: !!o.haveTextBox }));
      const { channels, otherText } = parseAnswer(raw, { isMultiChoice: !!q.isMultiChoice, options });
      value = q.isMultiChoice ? channels.map((c) => clip(c, MAX_VALUE)) : clip(channels[0] ?? raw, MAX_VALUE);
      other = otherText ? clip(otherText, MAX_VALUE) : null;
    } else {
      value = clip(unwrapOther(raw), MAX_VALUE);
    }
    if (value === "" || (Array.isArray(value) && value.length === 0)) continue;
    out.push({ name, value, other });
  }
  return out;
}

/**
 * The Create Event request body for one finished survey response, or null when there is nothing to send.
 *  record: ApiProxyData row ({ id, email, surveyTitle, orderId, source, discountCode, answers (JSON text) })
 */
export function buildSurveyEvent({ record, questions, now = new Date() }) {
  const email = String(record?.email ?? "").trim();
  if (!EMAIL_PATTERN.test(email)) return null;

  let stored = [];
  try { stored = JSON.parse(record.answers || "[]"); } catch (_) { stored = []; }
  const answers = formatAnswers(stored, questions);
  if (answers.length === 0) return null;

  const isStorefront = record.source === "storefront";
  const time = now.toISOString();

  const eventProps = {};
  const profileProps = {};
  for (const { name, value, other } of answers) {
    eventProps[name] = value;
    profileProps[name] = value;
    if (other) {
      eventProps[`${name} (Other)`] = other;
      profileProps[`${name} (Other)`] = other;
    }
  }
  Object.assign(eventProps, {
    "Survey Title": record.surveyTitle || "",
    "Survey Source": isStorefront ? "Storefront" : "Thank-you page",
    Answers: answers.map(({ name, value, other }) => ({ Question: name, Answer: value, ...(other ? { Other: other } : {}) })),
  });
  if (!isStorefront && /^\d+$/.test(String(record.orderId ?? ""))) eventProps["Order ID"] = String(record.orderId);
  if (record.discountCode) eventProps["Discount Code"] = record.discountCode;

  Object.assign(profileProps, {
    "Feedback Tool Last Survey": record.surveyTitle || "",
    "Feedback Tool Last Survey Date": time,
  });

  return {
    data: {
      type: "event",
      attributes: {
        properties: eventProps,
        time,
        // Same response sent twice (retries, reloads) is recorded once
        unique_id: `feedback-tool-response-${record.id}`,
        metric: { data: { type: "metric", attributes: { name: SURVEY_METRIC } } },
        profile: { data: { type: "profile", attributes: { email, properties: profileProps } } },
      },
    },
  };
}

/** Test event for the settings page. `backfill` keeps it from triggering any flow. */
export function buildTestEvent({ email, shop, now = new Date() }) {
  return {
    data: {
      type: "event",
      attributes: {
        properties: { "Test": true, "Shop": shop },
        time: now.toISOString(),
        backfill: true,
        metric: { data: { type: "metric", attributes: { name: TEST_METRIC } } },
        profile: { data: { type: "profile", attributes: { email } } },
      },
    },
  };
}
