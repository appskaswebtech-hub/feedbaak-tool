// Style and texts of the thank-you page survey (checkout UI extension), saved in Survey.design.checkout.
//
// Checkout UI extensions cannot use CSS, custom colours or fonts, on every Shopify plan: they can only
// set the properties Shopify's checkout components offer, and the shades follow the store's checkout
// branding. So this file only allows values those components accept (API 2026-01):
//   s-box: background, border, borderRadius, padding · s-text: type, tone, color · s-heading
//   s-choice-list: variant · s-button: variant, inlineSize
//
// The defaults reproduce the form exactly as it looked before this setting existed, so surveys saved
// earlier look the same. The checkout extension keeps its own copy of these values
// (extensions/order-status-thank-you/src/style.js): change both together.

export const TEXT_LOOKS = ["heading", "bold", "normal", "small", "italic"];
export const TEXT_COLORS = ["default", "subdued", "info", "success", "warning", "critical"];

export const CHECKOUT_STYLE_DEFAULTS = {
  // Card
  background: "auto",
  border: "base",
  borderStyle: "solid",
  radius: "base",
  padding: "base",
  spacing: "base",
  align: "start",
  // Optional title and description above the questions
  title: "",
  titleLook: "heading",
  titleColor: "default",
  description: "",
  descriptionLook: "normal",
  descriptionColor: "subdued",
  // Reward line (only shown when the survey gives a reward)
  teaserText: "Finish this survey and get {amount} off your next order",
  teaserLook: "bold",
  teaserColor: "default",
  // "Question 1 of 3"
  showCounter: true,
  counterText: "Question {n} of {total}",
  counterLook: "normal",
  counterColor: "subdued",
  // Question and answers
  questionLook: "heading",
  questionColor: "default",
  choiceLayout: "auto",
  textFieldLabel: "Enter something",
  otherLabel: "Enter your response",
  ratingLow: "1 = Poor",
  ratingHigh: "5 = Excellent",
  npsLow: "0 = Not likely",
  npsHigh: "10 = Very likely",
  // Buttons
  submitText: "SUBMIT",
  submitVariant: "primary",
  nextText: "SAVE",
  nextVariant: "secondary",
  buttonWidth: "auto",
  // After submit
  thanksTitle: "Thanks for your feedback!",
  thanksTitleLook: "heading",
  thanksTitleColor: "default",
  thanksText: "Your response has been submitted",
  thanksTextLook: "normal",
  thanksTextColor: "default",
  // Reward code box
  rewardBackground: "subdued",
  rewardTitle: "Your reward: {amount} off",
  rewardText: "Use this code on your next order:",
  rewardNote: "Valid for one order.",
  copyText: "Copy code",
  copiedText: "Copied",
  loadingText: "Loading...",
};

// Allowed values for every select-like setting
export const CHECKOUT_STYLE_CHOICES = {
  background: ["auto", "base", "subdued", "transparent"],
  border: ["none", "base", "large", "large-100"],
  borderStyle: ["solid", "dashed", "dotted"],
  radius: ["none", "small", "base", "large", "large-100"],
  padding: ["small", "base", "large", "large-200"],
  spacing: ["small", "base", "large"],
  align: ["start", "center"],
  choiceLayout: ["auto", "list", "block", "inline", "grid"],
  submitVariant: ["primary", "secondary"],
  nextVariant: ["primary", "secondary"],
  buttonWidth: ["auto", "fill"],
  rewardBackground: ["auto", "base", "subdued", "transparent"],
};

// Free texts and their maximum length. An empty text falls back to the default, except the
// optional title and description, which are simply hidden when empty.
export const CHECKOUT_TEXT_LIMITS = {
  title: 80, description: 300, teaserText: 120, counterText: 60,
  textFieldLabel: 60, otherLabel: 60, ratingLow: 40, ratingHigh: 40, npsLow: 40, npsHigh: 40,
  submitText: 30, nextText: 30, thanksTitle: 80, thanksText: 200,
  rewardTitle: 80, rewardText: 120, rewardNote: 120, copyText: 30, copiedText: 30, loadingText: 40,
};
const OPTIONAL_TEXTS = ["title", "description"];

const LOOK_KEYS = ["titleLook", "descriptionLook", "teaserLook", "counterLook", "questionLook", "thanksTitleLook", "thanksTextLook"];
const COLOR_KEYS = ["titleColor", "descriptionColor", "teaserColor", "counterColor", "questionColor", "thanksTitleColor", "thanksTextColor"];

/** One line of plain text: control characters and runs of whitespace become single spaces. */
function cleanText(value) {
  let out = "";
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    out += code < 32 || code === 127 ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Keeps only known settings with allowed values; anything missing or invalid gets its default. */
export function sanitizeCheckoutStyle(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = { ...CHECKOUT_STYLE_DEFAULTS };

  for (const [key, allowed] of Object.entries(CHECKOUT_STYLE_CHOICES)) {
    if (allowed.includes(src[key])) out[key] = src[key];
  }
  for (const key of LOOK_KEYS) if (TEXT_LOOKS.includes(src[key])) out[key] = src[key];
  for (const key of COLOR_KEYS) if (TEXT_COLORS.includes(src[key])) out[key] = src[key];
  if (typeof src.showCounter === "boolean") out.showCounter = src.showCounter;

  for (const [key, max] of Object.entries(CHECKOUT_TEXT_LIMITS)) {
    if (typeof src[key] !== "string") continue;
    const text = Array.from(cleanText(src[key])).slice(0, max).join("").trim();
    if (text || OPTIONAL_TEXTS.includes(key)) out[key] = text;
  }
  return out;
}
