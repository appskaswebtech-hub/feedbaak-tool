// app/config/plans.js — the one place that says what each plan gets.
// Every limit check (survey editor, Integrations, AI suggestions) and the Plans page
// read from here, so the cards always show what the app really does.

export const MAX_SURVEYS = 10; // surveys a store can keep, on every plan

export const PLANS = {
  free: {
    name:          "free",
    label:         "Free",
    price:         0,
    surveyLimit:   MAX_SURVEYS,
    questionLimit: 5,        // questions per survey
    rewardSurveys: 1,        // surveys that can give a reward discount code
    klaviyo:       false,
    checkoutDesign: false,   // thank-you page design and texts editor
    attribution:   false,    // marketing attribution report
    exportResponses: false,  // download responses as Excel, CSV or JSON
    answerTags:    false,    // survey answers as order and customer tags (Settings > Automations)
    aiInsightsPerDay: 0,     // AI insight reports a store can create per day
    trialDays:     0,
  },
  pro: {
    name:          "pro",
    label:         "Pro",
    price:         2.99,     // USD every 30 days (was 10 until 2026-12-30)
    surveyLimit:   MAX_SURVEYS,
    questionLimit: 10,
    rewardSurveys: Infinity,
    klaviyo:       true,
    checkoutDesign: true,
    attribution:   true,
    exportResponses: true,
    answerTags:    true,
    aiInsightsPerDay: 0,     // AI insights are on Advanced only
    trialDays:     0,
  },
  advanced: {
    name:          "advanced",
    label:         "Advanced",
    price:         4.99,     // USD every 30 days (was 17 until 2026-12-30)
    surveyLimit:   MAX_SURVEYS,
    questionLimit: Infinity,
    rewardSurveys: Infinity,
    klaviyo:       true,
    checkoutDesign: true,
    attribution:   true,
    exportResponses: true,
    answerTags:    true,
    aiInsightsPerDay: 5,
    trialDays:     0,
  },
};

export const DEFAULT_PLAN = PLANS.free;

/** "$2.99" for a USD amount; whole amounts keep their cents too ("$5.00"), as Shopify shows them. */
export function formatPrice(amount) {
  const n = Number(amount);
  return `$${(Number.isFinite(n) ? n : 0).toFixed(2)}`;
}

export const PLAN_KEYS = Object.keys(PLANS); // ["free", "pro", "advanced"]

export const PLAN_LABELS = { free: "Free", pro: "Pro", advanced: "Advanced" };

// The plan for a stored plan name; anything unknown counts as Free.
export function planFor(planName) {
  return PLANS[planName] ?? DEFAULT_PLAN;
}

// Questions per survey for a plan: a number, or Infinity.
export function questionLimitFor(planName) {
  return planFor(planName).questionLimit;
}

export function klaviyoAllowed(planName) {
  return planFor(planName).klaviyo === true;
}

// Pro features by key: "checkoutDesign", "attribution", "exportResponses", "klaviyo", "answerTags".
export function planAllows(planName, feature) {
  return planFor(planName)[feature] === true;
}

// AI insight reports per day for a plan (0 = not on this plan).
export function aiInsightsPerDay(planName) {
  return planFor(planName).aiInsightsPerDay ?? 0;
}

// What the Plans page lists for each plan. Keep it true to the limits above.
export const PLAN_FEATURES = {
  free: [
    "Up to 5 questions per survey",
    `Up to ${MAX_SURVEYS} surveys`,
    "Thank-you page and storefront surveys",
    "All question types, skip logic and 5 languages",
    "Shuffle answer order",
    "Reward discount code on 1 survey",
    "Suggested questions in 5 languages",
    "Responses and reports: charts, ratings and NPS",
    "Shopify Flow trigger with ready-made workflows",
  ],
  pro: [
    "Everything in Free",
    "Up to 10 questions per survey",
    "Reward discount codes on every survey",
    "Thank-you page design and texts",
    "Marketing attribution report",
    "Export responses (Excel, CSV, JSON)",
    "Klaviyo integration",
    "Order and customer tags from answers",
    "Happy and unhappy customer tags",
  ],
  advanced: [
    "Everything in Pro",
    "Unlimited questions per survey",
  ],
};

// Plans page lines for AI insights. Shown only when the server has an AI provider set up,
// so the cards never promise something the app cannot do.
export const AI_PLAN_FEATURES = {
  free: [],
  pro: [],
  advanced: [`AI insights: themes, sentiment, summary and next steps (${PLANS.advanced.aiInsightsPerDay} reports a day)`],
};
