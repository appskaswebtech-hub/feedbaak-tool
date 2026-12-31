// app/routes/app.create-survey.jsx

import { json, redirect } from "@remix-run/node";
import { useLoaderData, useActionData, useNavigate, useNavigation, useSubmit, useSearchParams } from "@remix-run/react";
import { PrismaClient } from "@prisma/client";
import { useState, useEffect, useRef } from "react";
import { bool, Modal, TextField, TextArea, NumberField, Select, Checkbox, Switch, DateField, ColorField, Aside, AsideCard } from "../components/polaris";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { MAX_SURVEYS, PLAN_LABELS, planFor, planAllows, questionLimitFor } from "../config/plans";
import { getT, LANG_KEY_TO_ISO } from "../utils/translations";
import { useAppBridge } from "@shopify/app-bridge-react";
import { SURVEY_TEMPLATES } from "../utils/surveyTemplates";
import { TARGET_TYPES } from "../utils/surveyStatus";
import { parseReward, sanitizeReward, rewardAllowedOnPlan } from "../utils/reward";
import { sanitizeCheckoutStyle } from "../utils/checkoutStyle";
import CheckoutStyleEditor from "../components/CheckoutStyleEditor";
import PageTargetsField from "../components/PageTargetsField";
import { parsePageTargets, sanitizePageTargets, serializePageTargets, SPECIFIC_TYPES } from "../utils/pageTargets";

const prisma = new PrismaClient();


const LANGUAGES = {
  default: { label: "Default (English)", flag: "", badge: "info",    isoCode: "en" },
  french:  { label: "French",            flag: "", badge: "magic",   isoCode: "fr" },
  spanish: { label: "Spanish",           flag: "", badge: "warning", isoCode: "es" },
  italian: { label: "Italian",           flag: "", badge: "success", isoCode: "it" },
  german:  { label: "German",            flag: "", badge: "info",    isoCode: "de" },
};

const CONDITIONAL_LABELS = {
  default: { yes: "Yes", no: "No"   },
  french:  { yes: "Oui", no: "Non"  },
  spanish: { yes: "Sí",  no: "No"   },
  italian: { yes: "Sì",  no: "No"   },
  german:  { yes: "Ja",  no: "Nein" },
};


const PLACEMENT_OPTIONS = [
  { label: "Thank-you page (after checkout)", value: "thankyou" },
  { label: "Storefront pages (home, product, collection, cart...)", value: "storefront" },
  { label: "Both", value: "both" },
];

const STOREFRONT_TARGET_TYPES = [
  { value: "all",        label: "Every visitor" },
  { value: "product",    label: "Visitors on specific product pages" },
  { value: "collection", label: "Visitors on specific collection pages" },
  { value: "country",    label: "Visitors from specific countries" },
  { value: "min_total",  label: "Visitors with a cart above a minimum amount" },
];

const DEFAULT_DESIGN = {
  accent: "#4f46e5", background: "#ffffff", text: "#1b1b3a", radius: 12, font: "inherit",
  layout: "card", position: "bottom-right", trigger: "delay", triggerValue: 5, frequency: "week",
};

const parseJsonSafe = (text, fallback) => {
  try { const v = text ? JSON.parse(text) : fallback; return v ?? fallback; } catch (_) { return fallback; }
};

// Keep only known design settings, with safe values
const sanitizeDesign = (raw) => {
  const d = raw && typeof raw === "object" ? raw : {};
  const color = (v, fallback) => (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : fallback);
  const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
  const num = (v, min, max, fallback) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
  return {
    accent: color(d.accent, DEFAULT_DESIGN.accent),
    background: color(d.background, DEFAULT_DESIGN.background),
    text: color(d.text, DEFAULT_DESIGN.text),
    radius: num(d.radius, 0, 32, DEFAULT_DESIGN.radius),
    font: pick(d.font, ["inherit", "serif", "system", "mono"], "inherit"),
    layout: pick(d.layout, ["card", "flat"], "card"),
    position: pick(d.position, ["bottom-right", "bottom-left", "center"], "bottom-right"),
    trigger: pick(d.trigger, ["immediate", "delay", "scroll", "exit"], "delay"),
    triggerValue: num(d.triggerValue, 0, 600, 5),
    frequency: pick(d.frequency, ["always", "session", "week"], "week"),
    // Thank-you page form: style and texts (see utils/checkoutStyle.js)
    checkout: sanitizeCheckoutStyle(d.checkout),
  };
};

const parseRules = (text) => {
  try { const v = text ? JSON.parse(text) : []; return Array.isArray(v) ? v : []; } catch (_) { return []; }
};

const kindOf = (q) =>
  q.questionType === "rating" ? "rating"
  : q.questionType === "nps" ? "nps"
  : q.isConditional ? "conditional"
  : q.isTextBox ? "text"
  : q.isMultiChoice ? "multi"
  : "single";

const KIND_OPTIONS = [
  { label: "Single choice", value: "single" },
  { label: "Multiple choice", value: "multi" },
  { label: "Yes / No (conditional)", value: "conditional" },
  { label: "Text box", value: "text" },
  { label: "Star rating (1-5)", value: "rating" },
  { label: "NPS score (0-10)", value: "nps" },
];

const toDateInput = (v) => {
  if (!v) return "";
  const d = new Date(v);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const getLang = (survey) =>
  survey.language ?? (survey.isFrenchVersion ? "french" : "default");

// Optional scope for survey rewards: true when this shop has allowed the app to create discount codes
async function canCreateDiscounts(scopes) {
  try { return (await scopes.query()).granted.includes("write_discounts"); } catch (_) { return false; }
}

// Shop currency (ISO code), stored with a fixed-amount reward so customers see the right currency
async function shopCurrency(admin) {
  try {
    const res = await admin.graphql(`#graphql
      query RewardShopCurrency { shop { currencyCode } }`);
    const body = await res.json();
    return body?.data?.shop?.currencyCode ?? null;
  } catch (_) {
    return null;
  }
}

// Can this survey give a reward on this plan? (see rewardAllowedOnPlan)
const rewardAllowed = (planName, surveys, surveyId) =>
  rewardAllowedOnPlan(planFor(planName).rewardSurveys, surveys, surveyId);

// ─── LOADER ───────────────────────────────────────────────────
export const loader = async ({ request }) => {
  const { session, scopes } = await authenticate.admin(request);
  const shop = session.shop;

  const url    = new URL(request.url);
  const editId = url.searchParams.get("edit");

  const shopPlan = await getShopPlanFromDB(shop);
  const planName = shopPlan.name ?? "free";
  const rawLimit = questionLimitFor(planName);

  const surveys = await prisma.survey.findMany({
    where: { shop },
    include: { questions: { include: { answers: true } } },
  });

  const hasReachedLimit = surveys.length >= MAX_SURVEYS;
  const usedLanguages   = surveys.map((s) => getLang(s));

  let editSurvey = null;
  if (editId) editSurvey = surveys.find((s) => s.id === parseInt(editId)) || null;

  if (hasReachedLimit && !editSurvey) return redirect("/app/");

  return json({
    surveys, hasReachedLimit, usedLanguages, shop, planName,
    questionLimit: rawLimit === Infinity ? null : rawLimit,
    maxSurveys: MAX_SURVEYS, editSurvey,
    discountsAllowed: await canCreateDiscounts(scopes),
    rewardAllowed: rewardAllowed(planName, surveys, editSurvey?.id ?? null),
    designAllowed: planAllows(planName, "checkoutDesign"),
  });
};

// ─── ACTION ───────────────────────────────────────────────────
export const action = async ({ request }) => {
  const { session, scopes, admin } = await authenticate.admin(request);
  const shop = session.shop;

  const formData    = await request.formData();
  const surveyTitle = formData.get("quizTitle");
  const questions   = JSON.parse(formData.get("questions"));
  const surveyIdVal = formData.get("surveyId");
  const surveyId    = surveyIdVal && surveyIdVal !== "" ? parseInt(surveyIdVal) : null;
  const language    = formData.get("language") || "default";
  const returnLang  = formData.get("returnLang") || "default";

  const isActive    = formData.get("isActive") !== "false";
  const startsAtRaw = formData.get("startsAt") || "";
  const endsAtRaw   = formData.get("endsAt") || "";
  const startsAt    = startsAtRaw ? new Date(`${startsAtRaw}T00:00:00`) : null;
  const endsAt      = endsAtRaw ? new Date(`${endsAtRaw}T23:59:59`) : null;
  const rawTarget   = formData.get("targetType");
  const targetType  = ["all", "product", "collection", "country", "min_total"].includes(rawTarget) ? rawTarget : "all";
  const targetValue = targetType === "all" ? null : (formData.get("targetValue") || null);
  const placement   = ["thankyou", "storefront", "both"].includes(formData.get("placement")) ? formData.get("placement") : "thankyou";
  // Page types plus, optionally, the exact products / collections / pages / blogs (utils/pageTargets)
  const pageTargets = sanitizePageTargets(formData.get("pageTargets"));
  const design      = JSON.stringify(sanitizeDesign(parseJsonSafe(formData.get("design"), {})));
  const rewardData  = sanitizeReward(parseJsonSafe(formData.get("reward"), {}));
  if (rewardData.enabled && rewardData.type === "fixed") rewardData.currency = (await shopCurrency(admin)) ?? rewardData.currency;
  const reward      = JSON.stringify(rewardData);
  const surveyExtras = { isActive, startsAt, endsAt, targetType, targetValue, placement, pageTargets, design, reward };

  const isFrenchVersion = language === "french";
  const condLabels = CONDITIONAL_LABELS[language] ?? CONDITIONAL_LABELS.default;

  const shopPlan      = await getShopPlanFromDB(shop);
  const planName      = shopPlan.name ?? "free";
  const questionLimit = questionLimitFor(planName);

  // Thank-you page design and texts are a Pro feature. On Free the saved design is kept as it
  // is (a new survey gets the default look), whatever the browser sends.
  if (!planAllows(planName, "checkoutDesign")) {
    const previous = surveyId ? await prisma.survey.findFirst({ where: { id: surveyId, shop }, select: { design: true } }) : null;
    const designObj = JSON.parse(design);
    designObj.checkout = sanitizeCheckoutStyle(parseJsonSafe(previous?.design, {})?.checkout);
    surveyExtras.design = JSON.stringify(designObj);
  }

  if (questionLimit !== Infinity && questions.length > questionLimit)
    return json({ error: `Your ${PLAN_LABELS[planName]} plan allows only ${questionLimit} question(s). You have ${questions.length}. Please upgrade.`, limitReached: true }, { status: 403 });

  if (!surveyTitle || surveyTitle.trim() === "")
    return json({ error: "Survey title is required." }, { status: 400 });

  if (!questions || questions.length === 0)
    return json({ error: "Survey must have at least one question." }, { status: 400 });

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    if (!q.text || q.text.trim() === "")
      return json({ error: `Question ${i + 1} must have text.` }, { status: 400 });
    if (q.questionType !== "rating" && q.questionType !== "nps" && (q.isMultiChoice || (!q.isTextBox && !q.isConditional))) {
      if (!q.options || q.options.length === 0)
        return json({ error: `Question ${i + 1} must have at least one option.` }, { status: 400 });
      for (let j = 0; j < q.options.length; j++) {
        if (!q.options[j].text || q.options[j].text.trim() === "")
          return json({ error: `Question ${i + 1}, Option ${j + 1} must have text.` }, { status: 400 });
      }
    }
  }

  if (startsAt && endsAt && endsAt < startsAt)
    return json({ error: "The end date must be after the start date." }, { status: 400 });

  if (rewardData.enabled && !(rewardData.value > 0))
    return json({ error: "Enter a reward amount greater than 0, or turn the reward off." }, { status: 400 });
  // Never promise customers a reward the app can't create
  if (rewardData.enabled && !(await canCreateDiscounts(scopes)))
    return json({ error: "Allow the app to create discount codes (in the Reward section), or turn the reward off." }, { status: 400 });
  if (rewardData.enabled) {
    const shopSurveys = await prisma.survey.findMany({ where: { shop }, select: { id: true, reward: true } });
    if (!rewardAllowed(planName, shopSurveys, surveyId))
      return json({ error: `The ${PLAN_LABELS[planName]} plan gives a reward discount code on 1 survey, and another survey already has one. Upgrade to Pro for rewards on every survey, or turn the reward off here.`, limitReached: true }, { status: 403 });
  }

  try {
    if (!surveyId) {
      const surveyCount = await prisma.survey.count({ where: { shop } });
      if (surveyCount >= MAX_SURVEYS)
        return json({ error: `Maximum survey limit reached (max ${MAX_SURVEYS}).` }, { status: 400 });
    }

    const questionData = questions.map((q, qi) => {
      const isRating = q.questionType === "rating";
      const isNps    = q.questionType === "nps";
      const special  = isRating || isNps;

      // Skip rules: only forward jumps ("end" or a later question) are kept
      const rules = (Array.isArray(q.branchRules) ? q.branchRules : [])
        .filter((r) => ["eq", "lte", "gte"].includes(r.op) && String(r.value ?? "") !== ""
          && (r.goTo === "end" || (Number.isInteger(Number(r.goTo)) && Number(r.goTo) > qi + 1 && Number(r.goTo) <= questions.length)))
        .map((r) => ({ op: r.op, value: String(r.value), goTo: r.goTo === "end" ? "end" : Number(r.goTo) }));

      const answers = isRating ? [1, 2, 3, 4, 5].map((n) => ({ text: String(n), haveTextBox: false }))
        : isNps ? Array.from({ length: 11 }, (_, n) => ({ text: String(n), haveTextBox: false }))
        : q.isConditional ? [{ text: condLabels.yes, haveTextBox: false }, { text: condLabels.no, haveTextBox: false }]
        : q.isTextBox ? []
        : q.options.map((o) => ({ text: o.text, haveTextBox: o.haveTextBox || false }));

      return {
        text:            q.text,
        isMultiChoice:   special ? false : q.isConditional ? false : q.isTextBox ? false : q.isMultiChoice || false,
        isConditional:   special ? false : q.isConditional ? (q.isMultiChoice ? false : q.isTextBox ? false : true) : false,
        isTextBox:       special ? false : q.isConditional ? false : q.isMultiChoice ? false : q.isTextBox || false,
        isSingle:        !special && !q.isConditional && !q.isTextBox && !q.isMultiChoice,
        questionType:    special ? q.questionType : null,
        branchRules:     rules.length > 0 && !q.isMultiChoice && !q.isTextBox ? JSON.stringify(rules) : null,
        // Single and multiple choice only
        shuffleOptions:  !special && !q.isConditional && !q.isTextBox && q.shuffleOptions === true,
        conditionAnswer: null,
        answers: { create: answers },
      };
    });

    if (surveyId) {
      const existing = await prisma.survey.findFirst({ where: { id: surveyId, shop } });
      if (!existing) return json({ error: "Survey not found or access denied." }, { status: 403 });
      await prisma.answer.deleteMany({ where: { question: { surveyId } } });
      await prisma.question.deleteMany({ where: { surveyId } });
      await prisma.survey.update({ where: { id: surveyId }, data: { title: surveyTitle, shop, language, isFrenchVersion, ...surveyExtras, questions: { create: questionData } } });
    } else {
      await prisma.survey.create({ data: { title: surveyTitle, shop, language, isFrenchVersion, ...surveyExtras, questions: { create: questionData } } });
    }

    // Redirect back preserving the UI language
    const redirectUrl = returnLang && returnLang !== "default" ? `/app/?lang=${returnLang}` : "/app/";
    return redirect(redirectUrl);
  } catch (error) {
    console.error("Error saving survey:", error);
    if (error.code === "P2002") return json({ error: "You already have a survey with this title. Please choose a different title." }, { status: 400 });
    return json({ error: "Failed to save survey." }, { status: 500 });
  }
};

// ─── COMPONENT ────────────────────────────────────────────────

// One Polaris icon per template (by position, like the old artwork)
const TEMPLATE_ICONS = ["chat", "star", "delivery", "gauge"];

const KIND_BADGES = {
  single:      { label: "Single choice",   tone: "info" },
  multi:       { label: "Multiple choice", tone: "success" },
  conditional: { label: "Yes / No",        tone: "warning" },
  text:        { label: "Text box",        tone: "neutral" },
  rating:      { label: "Star rating 1-5", tone: "info" },
  nps:         { label: "NPS 0-10",        tone: "info" },
};

const AI_TYPE_LABELS = { single: "Single choice", multiChoice: "Multiple choice", conditional: "Yes / No", textBox: "Text box" };

const PLACEMENT_SHORT = { thankyou: "Thank-you page", storefront: "Storefront pages", both: "Both" };

/** "What to do next" box shown after a template or "Create a custom survey" click */
function NextSteps({ id, icon, heading, intro, steps, onHide }) {
  // A plain div is the scroll target: <s-section> itself has no box of its own, so scrollIntoView
  // on it does nothing. The margin keeps the section heading in view above the box.
  return (
    <div id={id} style={{ scrollMarginTop: 64 }}>
    <s-box padding="base" borderRadius="base" border="base" background="subdued">
      <s-stack gap="small-200">
        <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-icon type={icon} tone="success" />
            <s-heading>{heading}</s-heading>
          </s-stack>
          <s-button variant="tertiary" icon="x" accessibilityLabel="Hide these steps" onClick={onHide} />
        </s-stack>
        {intro && <s-text type="strong">{intro}</s-text>}
        <s-ordered-list>
          {steps.map((text) => <s-list-item key={text}>{text}</s-list-item>)}
        </s-ordered-list>
      </s-stack>
    </s-box>
    </div>
  );
}

export default function CreateSurvey() {
  const {
    usedLanguages,
    shop, planName, questionLimit, editSurvey, discountsAllowed: discountsAllowedAtLoad, rewardAllowed: rewardOnPlan, designAllowed,
  } = useLoaderData();
  const actionData = useActionData();
  const navigate   = useNavigate();
  const navigation = useNavigation();
  const submit     = useSubmit();

  const isEditing = !!editSurvey;

  const uiLanguage = "default";
  const t          = getT(LANG_KEY_TO_ISO[uiLanguage] ?? "en");

  // ── Survey language (for the survey content itself) ────────
  const initialSurveyLang = isEditing ? getLang(editSurvey) : "default";
  const [surveyLanguage, setSurveyLanguage] = useState(initialSurveyLang);
  const condLabels = CONDITIONAL_LABELS[surveyLanguage] ?? CONDITIONAL_LABELS.default;

  const [surveyTitle, setSurveyTitle] = useState(isEditing ? editSurvey.title : "");
  const [questions, setQuestions]     = useState(() => {
    if (!isEditing) return [];
    return editSurvey.questions.map((q) => ({
      text: q.text,
      isConditional: q.isConditional || false,
      isMultiChoice: q.isMultiChoice || false,
      isTextBox:     q.isTextBox     || false,
      isSingle:      !q.isConditional && !q.isMultiChoice && !q.isTextBox && !q.questionType,
      questionType:  q.questionType || null,
      branchRules:   parseRules(q.branchRules),
      shuffleOptions: q.shuffleOptions === true,
      options: (q.isTextBox || q.questionType) ? [{ text: "" }] : q.answers.map((a) => ({ text: a.text, haveTextBox: a.haveTextBox || false })),
    }));
  });

  const shopifyBridge = useAppBridge();
  const initialTargetValue = (() => { try { return editSurvey?.targetValue ? JSON.parse(editSurvey.targetValue) : null; } catch (_) { return null; } })();
  const [isActive, setIsActive]           = useState(editSurvey ? editSurvey.isActive !== false : true);
  const [startsAt, setStartsAt]           = useState(toDateInput(editSurvey?.startsAt));
  const [endsAt, setEndsAt]               = useState(toDateInput(editSurvey?.endsAt));
  const [placement, setPlacement]         = useState(editSurvey?.placement || "thankyou");
  // Pages (storefront): page types, plus per type "all" or the exact items chosen (utils/pageTargets)
  const [initialPages]                    = useState(() => parsePageTargets(editSurvey?.pageTargets));
  const [pageTargets, setPageTargets]     = useState(initialPages.types);
  const [pageItems, setPageItems]         = useState(initialPages.specific);
  const [pageScope, setPageScope]         = useState(() =>
    Object.fromEntries(SPECIFIC_TYPES.map((t) => [t, initialPages.specific[t].length > 0 ? "specific" : "all"])));
  const [design, setDesign]               = useState(sanitizeDesign(parseJsonSafe(editSurvey?.design, DEFAULT_DESIGN)));
  const updateDesign = (patch) => setDesign((prev) => ({ ...prev, ...patch }));
  const showsOnStorefront = placement === "storefront" || placement === "both";
  const showsOnThankYou   = placement === "thankyou" || placement === "both";

  // ── Reward (discount code when the survey is finished) ──
  const [reward, setReward] = useState(() => {
    const r = parseReward(editSurvey?.reward);
    return { ...r, value: String(r.value), days: String(r.days) }; // number fields hold strings
  });
  const updateReward = (patch) => setReward((prev) => ({ ...prev, ...patch }));
  const [discountsAllowed, setDiscountsAllowed] = useState(!!discountsAllowedAtLoad);
  const [scopeRequesting, setScopeRequesting]   = useState(false);
  const [scopeError, setScopeError]             = useState("");
  const allowDiscounts = async () => {
    setScopeRequesting(true);
    setScopeError("");
    try {
      const response = await shopifyBridge.scopes.request(["write_discounts"]);
      if (response?.result === "granted-all") setDiscountsAllowed(true);
      else setScopeError("Permission was not given. Rewards need it to create discount codes.");
    } catch (e) {
      console.error("Scope request failed:", e);
      setScopeError("Could not ask for permission. Reload the page and try again.");
    } finally {
      setScopeRequesting(false);
    }
  };
  const togglePage = (value) => setPageTargets((prev) => {
    if (value === "all") return ["all"];
    const without = prev.filter((p) => p !== "all" && p !== value);
    const next = prev.includes(value) ? without : [...without, value];
    return next.length > 0 ? next : ["all"];
  });
  const setScopeFor = (type, value) => { setPageScope((prev) => ({ ...prev, [type]: value })); clearValidation(); };
  const setItemsFor = (type, list) => { setPageItems((prev) => ({ ...prev, [type]: list })); clearValidation(); };
  // Types set to "only the ones I choose": their items are saved, the others mean every page of the type
  const pageTargetsJson = () => serializePageTargets({
    types: pageTargets,
    specific: Object.fromEntries(SPECIFIC_TYPES.map((t) => [t, pageScope[t] === "specific" ? pageItems[t] : []])),
  });
  const [targetType, setTargetType]       = useState(editSurvey?.targetType || "all");
  const [targetItems, setTargetItems]     = useState(Array.isArray(initialTargetValue) && ["product", "collection"].includes(editSurvey?.targetType) ? initialTargetValue : []);
  const [countriesText, setCountriesText] = useState(editSurvey?.targetType === "country" && Array.isArray(initialTargetValue) ? initialTargetValue.join(", ") : "");
  const [minTotal, setMinTotal]           = useState(editSurvey?.targetType === "min_total" && initialTargetValue ? String(initialTargetValue.amount ?? "") : "");

  const targetValueJson =
    targetType === "product" || targetType === "collection" ? JSON.stringify(targetItems)
    : targetType === "country" ? JSON.stringify(countriesText.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean))
    : targetType === "min_total" ? JSON.stringify({ amount: Number(minTotal) || 0 })
    : "";

  const [validationError, setValidationError] = useState("");

  // AI states
  const [aiSuggestModalOpen, setAiSuggestModalOpen] = useState(false);
  const [aiSuggestions, setAiSuggestions]           = useState([]);
  const [aiLoading, setAiLoading]                   = useState(false);
  const [aiError, setAiError]                       = useState("");
  const [aiSource, setAiSource]                     = useState("ai"); // "ai" | "templates"
  const [selectedSuggestions, setSelectedSuggestions] = useState([]);
  const [aiStoreName, setAiStoreName]               = useState("");
  const [aiLanguageLabel, setAiLanguageLabel]       = useState("English");

  const isSubmitting     = navigation.state === "submitting" || navigation.state === "loading";
  const limitLabel       = questionLimit === null ? "∞" : questionLimit;
  const hasReachedQLimit = questionLimit !== null && questions.length >= questionLimit;

  const clearValidation = () => setValidationError("");

  const handleInputChange = (index, field, value) => {
    const updated = [...questions];
    updated[index] = { ...updated[index], [field]: value };
    const q = updated[index];
    updated[index].isSingle = !q.isConditional && !q.isTextBox && !q.isMultiChoice;
    setQuestions(updated); clearValidation();
  };

  const handleAddQuestion    = () => { if (hasReachedQLimit) return; setQuestions([...questions, { text: "", options: [{ text: "" }], isSingle: true, questionType: null, branchRules: [] }]); };
  // Removing a question also fixes skip rules that point at (or past) it
  const handleRemoveQuestion = (i) => {
    const removedNumber = i + 1;
    setQuestions(
      questions
        .filter((_, idx) => idx !== i)
        .map((q) => ({
          ...q,
          branchRules: (q.branchRules || [])
            .filter((r) => r.goTo === "end" || Number(r.goTo) !== removedNumber)
            .map((r) => (r.goTo !== "end" && Number(r.goTo) > removedNumber ? { ...r, goTo: Number(r.goTo) - 1 } : r)),
        })),
    );
  };

  const setQuestionKind = (index, kind) => {
    const u = [...questions];
    const q = { ...u[index] };
    if (kindOf(q) === kind) return; // no change (select may report the same value twice)
    q.isSingle      = kind === "single";
    q.isMultiChoice = kind === "multi";
    q.isConditional = kind === "conditional";
    q.isTextBox     = kind === "text";
    q.questionType  = kind === "rating" || kind === "nps" ? kind : null;
    if (kind === "conditional") q.options = [{ text: condLabels.yes, haveTextBox: false }, { text: condLabels.no, haveTextBox: false }];
    else if (!q.options || q.options.length === 0) q.options = [{ text: "" }];
    q.branchRules = []; // rules depend on the answers, so start fresh
    if (kind !== "single" && kind !== "multi") q.shuffleOptions = false;
    u[index] = q; setQuestions(u); clearValidation();
  };

  // ── Skip rules ──
  const ruleValueOptions = (q) => {
    const kind = kindOf(q);
    if (kind === "rating") return [1, 2, 3, 4, 5].map((n) => ({ label: String(n), value: String(n) }));
    if (kind === "nps") return Array.from({ length: 11 }, (_, n) => ({ label: String(n), value: String(n) }));
    if (kind === "conditional") return [{ label: condLabels.yes, value: condLabels.yes }, { label: condLabels.no, value: condLabels.no }];
    return (q.options || []).filter((o) => o.text && o.text.trim()).map((o) => ({ label: o.text, value: o.text }));
  };
  const updateRules = (qi, fn) => {
    const u = [...questions]; u[qi] = { ...u[qi], branchRules: fn([...(u[qi].branchRules || [])]) }; setQuestions(u); clearValidation();
  };
  const handleAddRule = (qi) => {
    const q = questions[qi]; const kind = kindOf(q); const vals = ruleValueOptions(q);
    const defaultValue = kind === "rating" ? "3" : kind === "nps" ? "6" : kind === "conditional" ? condLabels.no : (vals[0]?.value ?? "");
    updateRules(qi, (rules) => [...rules, { op: kind === "rating" || kind === "nps" ? "lte" : "eq", value: defaultValue, goTo: qi + 2 <= questions.length ? qi + 2 : "end" }]);
  };
  const handleUpdateRule = (qi, ri, patch) => updateRules(qi, (rules) => { rules[ri] = { ...rules[ri], ...patch }; return rules; });
  const handleRemoveRule = (qi, ri) => updateRules(qi, (rules) => rules.filter((_, i) => i !== ri));

  // ── Guided start: after a template or "custom survey" the page scrolls to the right place
  // and shows what to do next. `guide.n` changes on every click, so the scroll runs each time.
  const [guide, setGuide] = useState(null); // { kind: "template" | "custom", name, n }
  const [appliedTemplate, setAppliedTemplate] = useState(null); // key of the template in use
  const templateSnapshot = useRef(null); // questions exactly as the template filled them in
  useEffect(() => {
    if (!guide || typeof window === "undefined") return undefined;
    const targetId = guide.kind === "template" ? "guide-template" : "guide-custom";
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    // Custom survey: put the cursor in the title field once the scroll has settled
    const timer = guide.kind === "custom" && !surveyTitle.trim()
      ? window.setTimeout(() => { try { document.getElementById("survey-title")?.focus?.({ preventScroll: true }); } catch (_) { /* ignore */ } }, 500)
      : null;
    return () => { window.cancelAnimationFrame(frame); if (timer) window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guide?.n]);
  const toast = (message) => { try { shopifyBridge.toast.show(message); } catch (_) { /* toast is optional */ } };

  // ── Templates ──
  const applyTemplate = (tpl) => {
    let qs = tpl.questions();
    if (questionLimit !== null) qs = qs.slice(0, questionLimit);
    qs = qs.map((q) => ({ ...q, branchRules: (q.branchRules || []).filter((r) => r.goTo === "end" || Number(r.goTo) <= qs.length) }));
    setQuestions(qs);
    templateSnapshot.current = JSON.stringify(qs);
    if (!surveyTitle.trim()) setSurveyTitle(tpl.title);
    clearValidation();
    setAppliedTemplate(tpl.key);
    setGuide({ kind: "template", name: tpl.name, n: Date.now() });
    toast(`Template added: ${tpl.name}`);
  };

  // ── Custom survey: start from an empty question. A template the merchant has not touched is
  // cleared first (so "custom" really starts blank); anything they changed or wrote is kept.
  const startCustom = () => {
    const untouchedTemplate = appliedTemplate && templateSnapshot.current === JSON.stringify(questions);
    const base = untouchedTemplate ? [] : questions;
    if (untouchedTemplate) {
      const tpl = SURVEY_TEMPLATES.find((x) => x.key === appliedTemplate);
      if (tpl && surveyTitle === tpl.title) setSurveyTitle("");
    }
    setQuestions(base.length > 0 ? base : [{ text: "", options: [{ text: "" }], isSingle: true, questionType: null, branchRules: [] }]);
    templateSnapshot.current = null;
    setAppliedTemplate(null);
    clearValidation();
    setGuide({ kind: "custom", n: Date.now() });
  };

  // Pre-fill a template when opened with ?template=<key> (e.g. from the Attribution page). New surveys only.
  const [searchParams] = useSearchParams();
  const templateApplied = useRef(false);
  useEffect(() => {
    if (templateApplied.current || isEditing) return;
    templateApplied.current = true;
    const tpl = SURVEY_TEMPLATES.find((x) => x.key === searchParams.get("template"));
    if (tpl) applyTemplate(tpl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Product / collection picker ──
  const pickResources = async () => {
    try {
      const type = targetType === "collection" ? "collection" : "product";
      const selected = await shopifyBridge.resourcePicker({ type, multiple: true, selectionIds: targetItems.map((i) => ({ id: i.id })) });
      if (selected) setTargetItems(selected.map((r) => ({ id: r.id, title: r.title })));
    } catch (e) { console.error("Resource picker failed:", e); }
  };
  const handleAddOption    = (qi) => { const u = [...questions]; u[qi] = { ...u[qi], options: [...u[qi].options, { text: "" }] }; setQuestions(u); };
  const handleRemoveOption = (qi, oi) => { const u = [...questions]; u[qi] = { ...u[qi], options: u[qi].options.filter((_, i) => i !== oi) }; setQuestions(u); };
  const handleOptionText   = (qi, oi, v) => {
    const u = [...questions];
    u[qi] = { ...u[qi], options: u[qi].options.map((o, i) => (i === oi ? { ...o, text: v } : o)) };
    setQuestions(u); clearValidation();
  };

  // AI Suggest
  const handleAISuggest = async () => {
    setAiLoading(true); setAiError(""); setAiSuggestions([]); setSelectedSuggestions([]);
    setAiStoreName(""); setAiSuggestModalOpen(true);
    setAiLanguageLabel(LANGUAGES[surveyLanguage]?.label ?? "English");
    try {
      const res = await fetch("/api/suggest-questions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lang: LANGUAGES[surveyLanguage]?.isoCode ?? "en" }) });
      const data = await res.json();
      if (data.error) { setAiError(data.error); }
      else { setAiSuggestions(data.questions || []); setAiSource(data.source || "ai"); setAiStoreName(data.storeName || ""); setAiLanguageLabel(data.languageLabel || LANGUAGES[surveyLanguage]?.label || "English"); }
    } catch { setAiError("Failed to connect to AI."); }
    finally { setAiLoading(false); }
  };

  const setSuggestionSelected = (idx, on) => setSelectedSuggestions((p) => (on ? (p.includes(idx) ? p : [...p, idx]) : p.filter((i) => i !== idx)));
  const handleSelectAll = () => setSelectedSuggestions(selectedSuggestions.length === aiSuggestions.length ? [] : aiSuggestions.map((_, i) => i));
  const closeAiModal = () => { if (!aiLoading) { setAiSuggestModalOpen(false); setSelectedSuggestions([]); } };

  const handleAddSuggestedQuestions = () => {
    const cleaned = questions.filter((q) => q.text.trim() !== "" || q.options.some((o) => o.text.trim() !== ""));
    const toAdd = selectedSuggestions.map((idx) => {
      const s = aiSuggestions[idx]; const type = s.type || "single";
      return { text: s.text, isConditional: type === "conditional", isMultiChoice: type === "multiChoice", isTextBox: type === "textBox", isSingle: type === "single",
        options: type === "conditional" ? [{ text: condLabels.yes, haveTextBox: false }, { text: condLabels.no, haveTextBox: false }] : type === "textBox" ? [] : (s.options || []).map((o) => ({ text: typeof o === "string" ? o : o.text, haveTextBox: false })),
      };
    });
    const remaining = questionLimit === null ? toAdd.length : Math.max(0, questionLimit - cleaned.length);
    setQuestions([...cleaned, ...(questionLimit === null ? toAdd : toAdd.slice(0, remaining))]);
    setAiSuggestModalOpen(false); setSelectedSuggestions([]);
  };

  const validateForm = () => {
    const err = (msg) => { setValidationError(msg); return false; };
    if (!surveyTitle || !surveyTitle.trim()) return err(t("survey_title_required"));
    if (questions.length === 0) return err(t("must_have_question"));
    if (questionLimit !== null && questions.length > questionLimit) return err(t("plan_allows_only", { plan: PLAN_LABELS[planName], limit: questionLimit }));
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q.text || !q.text.trim()) return err(t("question_must_have_text", { n: i + 1 }));
      if (q.isTextBox || q.isConditional || q.questionType) continue;
      if (!q.options || q.options.length === 0) return err(t("question_must_have_option", { n: i + 1 }));
      const bad = q.options.findIndex((o) => !o.text || !o.text.trim());
      if (bad !== -1) return err(t("option_must_have_text", { q: i + 1, o: bad + 1 }));
    }
    if (showsOnStorefront && !pageTargets.includes("all")) {
      const PAGE_NOUNS = { product: ["product", "All product pages"], collection: ["collection", "All collection pages"], page: ["page", "All other pages"], blog: ["blog or post", "All blogs and posts"] };
      const empty = SPECIFIC_TYPES.find((t) => pageTargets.includes(t) && pageScope[t] === "specific" && pageItems[t].length === 0);
      if (empty) return err(`Pages: add at least one ${PAGE_NOUNS[empty][0]}, or choose "${PAGE_NOUNS[empty][1]}".`);
    }
    if ((targetType === "product" || targetType === "collection") && targetItems.length === 0)
      return err(`Pick at least one ${targetType} for this survey, or choose "Every order".`);
    if (targetType === "country" && countriesText.split(",").map((c) => c.trim()).filter(Boolean).length === 0)
      return err("Enter at least one country code, for example US, IN, GB.");
    if (targetType === "min_total" && !(Number(minTotal) > 0))
      return err("Enter a minimum order amount greater than 0.");
    if (startsAt && endsAt && endsAt < startsAt)
      return err("The end date must be after the start date.");
    if (reward.enabled && !(Number(reward.value) > 0))
      return err("Enter a reward amount greater than 0, or turn the reward off.");
    if (reward.enabled && reward.type === "percentage" && Number(reward.value) > 100)
      return err("A percentage reward can be at most 100%.");
    if (reward.enabled && !discountsAllowed)
      return err("Click \"Allow discount codes\" in the Reward section first, or turn the reward off.");
    return true;
  };

  // Posts the same fields the old <Form> sent, so the action above is unchanged.
  const handleSave = () => {
    if (isSubmitting) return;
    if (!validateForm()) {
      if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    clearValidation();
    const fd = new FormData();
    fd.append("quizTitle", surveyTitle);
    fd.append("questions", JSON.stringify(questions));
    fd.append("surveyId", isEditing ? String(editSurvey.id) : "");
    fd.append("language", surveyLanguage);
    fd.append("isFrenchVersion", String(surveyLanguage === "french"));
    fd.append("returnLang", uiLanguage);
    fd.append("isActive", String(isActive));
    fd.append("startsAt", startsAt);
    fd.append("endsAt", endsAt);
    fd.append("targetType", targetType);
    fd.append("targetValue", targetValueJson);
    fd.append("placement", placement);
    fd.append("pageTargets", pageTargetsJson());
    fd.append("design", JSON.stringify(design));
    fd.append("reward", JSON.stringify(reward));
    submit(fd, { method: "post" });
  };

  useEffect(() => {
    if (actionData?.error && typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }, [actionData]);

  const saveLabel = isEditing ? t("update_survey") : t("save_survey");
  const languageOptions = Object.entries(LANGUAGES).map(([key, { label }]) => {
    const alreadyUsed = usedLanguages.includes(key) && !(isEditing && getLang(editSurvey) === key);
    return { label: alreadyUsed ? `${label} (already used)` : label, value: key, disabled: alreadyUsed };
  });

  return (
    <s-page heading={isEditing ? "Edit survey" : "Create survey"}>
      <s-link slot="breadcrumb-actions" href="/app/analytics">Surveys</s-link>
      <s-button slot="primary-action" variant="primary" loading={bool(isSubmitting)} onClick={handleSave}>{saveLabel}</s-button>
      <s-button slot="secondary-actions" icon="magic" disabled={bool(isSubmitting)} onClick={handleAISuggest}>{t("ai_suggest_btn")}</s-button>

      {isSubmitting && (
        <s-banner tone="info">{`${isEditing ? t("updating_survey") : t("creating_survey")} ${t("please_wait")}`}</s-banner>
      )}
      {actionData?.error && (
        <s-banner tone={actionData.limitReached ? "warning" : "critical"} heading={actionData.limitReached ? "Plan limit reached" : "Could not save the survey"}>
          {actionData.error}
          {actionData.limitReached && (
            <s-button slot="secondary-actions" variant="secondary" onClick={() => navigate("/app/settings/plan")}>{t("upgrade_for_more")}</s-button>
          )}
        </s-banner>
      )}
      {validationError && (
        <s-banner tone="critical" heading="Please fix this before saving">{validationError}</s-banner>
      )}

      {/* ── Templates ── */}
      {!isEditing && (
        <s-section heading="Use a template or create a custom survey">
          <s-stack gap="base">
            <s-paragraph color="subdued">
              {`Choose one way to start. A template fills in the title and questions for you, and you can change everything afterwards. Or create a custom survey and write your own questions.${questionLimit !== null ? ` Your ${PLAN_LABELS[planName]} plan keeps the first ${questionLimit} question(s).` : ""}`}
            </s-paragraph>

            <s-text type="strong">Option 1: Use a ready-made template</s-text>
            <s-query-container>
              <s-grid gridTemplateColumns="@container (inline-size > 560px) 1fr 1fr, 1fr" gap="base">
                {SURVEY_TEMPLATES.map((tpl, i) => {
                  const inUse = appliedTemplate === tpl.key;
                  return (
                    <s-box key={tpl.key} padding="base" borderRadius="base" border="base" background={inUse ? "subdued" : "base"}>
                      <s-grid gridTemplateColumns="auto 1fr" gap="base" alignItems="start">
                        <s-icon type={TEMPLATE_ICONS[i % TEMPLATE_ICONS.length]} tone="info" />
                        <s-stack gap="small-200">
                          <s-stack direction="inline" gap="small-200" alignItems="center">
                            <s-text type="strong">{tpl.name}</s-text>
                            {inUse && <s-badge tone="success" icon="check">In use</s-badge>}
                          </s-stack>
                          <s-text color="subdued">{tpl.description}</s-text>
                          <s-box>
                            <s-button variant="secondary" disabled={bool(isSubmitting)} onClick={() => applyTemplate(tpl)}>
                              {inUse ? "Use again (resets questions)" : "Use this template"}
                            </s-button>
                          </s-box>
                        </s-stack>
                      </s-grid>
                    </s-box>
                  );
                })}
              </s-grid>
            </s-query-container>
            {questions.length > 0 && !appliedTemplate && (
              <s-text color="subdued">Using a template replaces the questions you have now.</s-text>
            )}

            <s-text type="strong">Option 2: Create a custom survey</s-text>
            <s-box padding="base" borderRadius="base" border="base">
              <s-grid gridTemplateColumns="auto 1fr" gap="base" alignItems="start">
                <s-icon type="edit" tone="info" />
                <s-stack gap="small-200">
                  <s-text type="strong">Write your own questions</s-text>
                  <s-text color="subdued">
                    Start with an empty question and build the survey step by step. Choose from single choice, multiple choice, Yes / No, text box, star rating and NPS questions.
                  </s-text>
                  <s-box>
                    <s-button variant="secondary" icon="plus" disabled={bool(isSubmitting)} onClick={startCustom}>Create a custom survey</s-button>
                  </s-box>
                </s-stack>
              </s-grid>
            </s-box>
          </s-stack>
        </s-section>
      )}

      {/* ── Survey details ── */}
      <s-section id="survey-details" heading={t("survey_details")}>
        <s-stack gap="base">
          {guide?.kind === "custom" && (
            <NextSteps
              id="guide-custom"
              icon="edit"
              heading="Create your custom survey"
              intro="What to do next:"
              onHide={() => setGuide(null)}
              steps={[
                'Survey title: a name only you see, for example "Post-purchase feedback". Customers don\'t see it.',
                "Questions: write your first question below and pick its type. Choice questions need answer options. Click Add question for more.",
                "Optional: use Skip logic to send customers to a later question, or end the survey, based on their answer.",
                `Where to show (now: ${PLACEMENT_SHORT[placement] ?? placement}), Who sees this survey and Reward: set them further down the page.`,
                "Click Save survey. Then follow the setup guide on Home to show it to customers.",
              ]}
            />
          )}
          <TextField
            id="survey-title"
            label={t("survey_title_label")}
            name="quizTitle"
            value={surveyTitle}
            onChange={(v) => { setSurveyTitle(v); clearValidation(); }}
            placeholder={t("survey_title_placeholder")}
            details={t("survey_title_help")}
            autocomplete="off"
            required
            disabled={isSubmitting}
          />

          {/* Only for older surveys created in another language */}
          {isEditing && surveyLanguage !== "default" && (
            <Select
              label={t("survey_language")}
              options={languageOptions}
              value={surveyLanguage}
              onChange={(v) => { if (LANGUAGES[v]) setSurveyLanguage(v); }}
              details={`${t("language_help")} Yes / No questions show "${condLabels.yes} / ${condLabels.no}".`}
              disabled={isSubmitting}
            />
          )}
        </s-stack>
      </s-section>

      {/* ── Questions ── */}
      <s-section id="survey-questions" heading={t("questions_heading")}>
        <s-button slot="secondary-actions" variant="secondary" icon="plus" disabled={bool(isSubmitting || hasReachedQLimit)} onClick={handleAddQuestion}>
          {t("add_question")}
        </s-button>
        <s-stack gap="base">
          {guide?.kind === "template" && (
            <NextSteps
              id="guide-template"
              icon="check-circle"
              heading={`Template added: ${guide.name}`}
              intro="What to do next:"
              onHide={() => setGuide(null)}
              steps={[
                "Check the title above and the questions below. Change any question or answer to fit your store, or delete one you don't need.",
                `Where to show: choose Thank-you page, Storefront pages or Both (now: ${PLACEMENT_SHORT[placement] ?? placement}).`,
                "Optional: Who sees this survey (products, collections, countries or order amount) and Reward (a discount code for finishing).",
                "Click Save survey at the top or bottom of this page.",
                "Then follow the setup guide on Home to show the survey to customers.",
              ]}
            />
          )}
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-badge tone={hasReachedQLimit ? "warning" : "info"}>{`${questions.length} / ${limitLabel}`}</s-badge>
            <s-text color="subdued">
              {questionLimit === null ? t("unlimited_on_advanced") : t("plan_allows", { plan: PLAN_LABELS[planName], limit: questionLimit })}
            </s-text>
          </s-stack>

          {hasReachedQLimit && questionLimit !== null && (
            <s-banner tone="warning">
              {t("question_limit_reached", { limit: questionLimit, plan: PLAN_LABELS[planName] })}
              <s-button slot="secondary-actions" variant="secondary" onClick={() => navigate("/app/settings/plan")}>{t("upgrade_for_more")}</s-button>
            </s-banner>
          )}

          {questions.length === 0 && (
            <s-box padding="base" borderRadius="base" border="base" background="subdued">
              <s-stack gap="small-200" alignItems="start">
                <s-text type="strong">No questions yet</s-text>
                <s-text color="subdued">Pick a template above, use AI suggestions, or add your first question.</s-text>
                <s-button variant="primary" icon="plus" disabled={bool(isSubmitting || hasReachedQLimit)} onClick={handleAddQuestion}>{t("add_question")}</s-button>
              </s-stack>
            </s-box>
          )}

          {questions.map((question, index) => {
            const kind = kindOf(question);
            const kindBadge = KIND_BADGES[kind] ?? KIND_BADGES.single;
            const canBranch = ["single", "conditional", "rating", "nps"].includes(kind);
            return (
              <s-box key={index} padding="base" borderRadius="base" border="base">
                <s-stack gap="base">
                  <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                    <s-stack direction="inline" gap="small-200" alignItems="center">
                      <s-heading>{`${t("question_label")} ${index + 1}`}</s-heading>
                      <s-badge tone={kindBadge.tone}>{kindBadge.label}</s-badge>
                    </s-stack>
                    <s-button variant="secondary" tone="critical" icon="delete" accessibilityLabel={t("remove_question")} disabled={bool(isSubmitting)} onClick={() => handleRemoveQuestion(index)} />
                  </s-stack>

                  <Select label={t("question_type")} options={KIND_OPTIONS} value={kind} onChange={(v) => setQuestionKind(index, v)} disabled={isSubmitting} />

                  <TextArea
                    label={t("question_text")}
                    placeholder={t("question_placeholder")}
                    value={question.text}
                    onChange={(v) => handleInputChange(index, "text", v)}
                    rows={2}
                    required
                    disabled={isSubmitting}
                  />

                  {/* Answer options */}
                  {!question.isTextBox && !question.questionType && (
                    <s-stack gap="small-200">
                      <s-text type="strong">{t("answer_options")}</s-text>
                      {question.isConditional ? (
                        <s-stack direction="inline" gap="small-200">
                          <s-badge tone="success">{condLabels.yes}</s-badge>
                          <s-badge tone="critical">{condLabels.no}</s-badge>
                          <s-text color="subdued">Fixed answers for Yes / No questions.</s-text>
                        </s-stack>
                      ) : (
                        <>
                          {question.options.map((option, oIdx) => (
                            <s-stack key={oIdx} direction="inline" gap="small-200" alignItems="center">
                              <s-box inlineSize="100%" maxInlineSize="560px">
                                <TextField
                                  label={`${t("option_placeholder")} ${oIdx + 1}`}
                                  labelAccessibilityVisibility="exclusive"
                                  placeholder={`${t("option_placeholder")} ${oIdx + 1}`}
                                  value={option.text}
                                  onChange={(v) => handleOptionText(index, oIdx, v)}
                                  autocomplete="off"
                                  required
                                  disabled={isSubmitting}
                                />
                              </s-box>
                              <s-button variant="secondary" icon="x" accessibilityLabel={t("remove_option")} disabled={bool(isSubmitting || question.options.length <= 1)} onClick={() => handleRemoveOption(index, oIdx)} />
                            </s-stack>
                          ))}
                          <s-box>
                            <s-button variant="secondary" icon="plus" disabled={bool(isSubmitting)} onClick={() => handleAddOption(index)}>{t("add_option")}</s-button>
                          </s-box>
                          <Checkbox
                            label="Shuffle answer order"
                            details={'Each customer sees the answers in a different order, so the first answer is not picked just because it comes first. Answers with a text box and "Other" or "None" stay last.'}
                            checked={question.shuffleOptions === true}
                            onChange={(on) => handleInputChange(index, "shuffleOptions", on === true)}
                            disabled={isSubmitting}
                          />
                        </>
                      )}
                    </s-stack>
                  )}

                  {question.questionType && (
                    <s-paragraph color="subdued">
                      {question.questionType === "rating"
                        ? "Customers pick 1 to 5 stars. The answer is saved as a number from 1 to 5."
                        : "Customers pick a score from 0 (not likely) to 10 (very likely). The answer is saved as a number from 0 to 10."}
                    </s-paragraph>
                  )}
                  {question.isTextBox && <s-paragraph color="subdued">{t("textbox_hint")}</s-paragraph>}

                  {/* Skip logic */}
                  {canBranch && (
                    <s-box padding="base" borderRadius="base" background="subdued">
                      <s-stack gap="small-200">
                        <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                          <s-stack gap="small-300">
                            <s-text type="strong">Skip logic (optional)</s-text>
                            <s-text color="subdued">
                              {kind === "conditional" && (question.branchRules || []).length === 0
                                ? `Default: choosing "${condLabels.no}" ends the survey. Add a rule to change that.`
                                : "Send customers to a later question, or end the survey, based on their answer."}
                            </s-text>
                          </s-stack>
                          <s-button variant="secondary" icon="plus" disabled={bool(isSubmitting)} onClick={() => handleAddRule(index)}>Add rule</s-button>
                        </s-stack>
                        {(question.branchRules || []).map((rule, ri) => (
                          <s-query-container key={ri}>
                            <s-grid gridTemplateColumns="@container (inline-size > 620px) 1fr 1fr 1.4fr auto, 1fr" gap="small-200" alignItems="end">
                              {(kind === "rating" || kind === "nps") ? (
                                <Select label="If the answer is" options={[{ label: "at most", value: "lte" }, { label: "at least", value: "gte" }, { label: "exactly", value: "eq" }]} value={rule.op} onChange={(v) => handleUpdateRule(index, ri, { op: v })} />
                              ) : (
                                <s-text>If the answer is</s-text>
                              )}
                              <Select label="Value" options={ruleValueOptions(question)} value={String(rule.value)} onChange={(v) => handleUpdateRule(index, ri, { value: v })} />
                              <Select
                                label="Then"
                                options={[
                                  ...Array.from({ length: Math.max(0, questions.length - (index + 1)) }, (_, k) => ({ label: `Go to question ${index + 2 + k}`, value: String(index + 2 + k) })),
                                  { label: "End the survey", value: "end" },
                                ]}
                                value={String(rule.goTo)}
                                onChange={(v) => handleUpdateRule(index, ri, { goTo: v === "end" ? "end" : Number(v) })}
                              />
                              <s-button variant="secondary" tone="critical" icon="delete" accessibilityLabel="Remove rule" onClick={() => handleRemoveRule(index, ri)} />
                            </s-grid>
                          </s-query-container>
                        ))}
                      </s-stack>
                    </s-box>
                  )}
                </s-stack>
              </s-box>
            );
          })}
        </s-stack>
      </s-section>

      {/* ── Where to show ── */}
      <s-section heading="Where to show">
        <s-stack gap="base">
          <Select label="Show this survey on" options={PLACEMENT_OPTIONS} value={placement} onChange={setPlacement} disabled={isSubmitting} />

          {showsOnStorefront && (
            <s-stack gap="base">
              <PageTargetsField
                types={pageTargets}
                onToggle={(value) => { togglePage(value); clearValidation(); }}
                scope={pageScope}
                onScopeChange={setScopeFor}
                items={pageItems}
                onItemsChange={setItemsFor}
                disabled={isSubmitting}
              />
              <s-banner tone="info">
                To make it appear, add the app to your theme: Online Store &gt; Themes &gt; Customize. Turn on the "Feedback survey pop-up" in App embeds, or add the "Feedback survey" block to a page for an inline survey.
              </s-banner>
            </s-stack>
          )}
        </s-stack>
      </s-section>

      {/* ── Storefront design ── */}
      {showsOnStorefront && (
        <s-section heading="Design and behavior (storefront)">
          <s-query-container>
            <s-grid gridTemplateColumns="@container (inline-size > 700px) 1fr 1fr, 1fr" gap="base" alignItems="start">
              <s-stack gap="base">
                <s-grid gridTemplateColumns="1fr 1fr 1fr" gap="small-200">
                  <ColorField label="Accent color" value={design.accent} onChange={(v) => updateDesign({ accent: v })} disabled={isSubmitting} />
                  <ColorField label="Background" value={design.background} onChange={(v) => updateDesign({ background: v })} disabled={isSubmitting} />
                  <ColorField label="Text color" value={design.text} onChange={(v) => updateDesign({ text: v })} disabled={isSubmitting} />
                </s-grid>
                <NumberField label="Corner roundness" suffix="px" min={0} max={32} step={1} value={String(design.radius)}
                  onChange={(v) => { const n = Number(v); if (v !== "" && Number.isFinite(n)) updateDesign({ radius: Math.min(32, Math.max(0, n)) }); }}
                  details="0 for square corners, up to 32" disabled={isSubmitting} />
                <s-grid gridTemplateColumns="1fr 1fr" gap="small-200">
                  <Select label="Layout" options={[{ label: "Card (border and shadow)", value: "card" }, { label: "Flat (no box)", value: "flat" }]} value={design.layout} onChange={(v) => updateDesign({ layout: v })} disabled={isSubmitting} />
                  <Select label="Font" options={[{ label: "Same as your theme", value: "inherit" }, { label: "Sans-serif", value: "system" }, { label: "Serif", value: "serif" }, { label: "Monospace", value: "mono" }]} value={design.font} onChange={(v) => updateDesign({ font: v })} disabled={isSubmitting} />
                </s-grid>
                <Select label="Pop-up position" options={[{ label: "Bottom right", value: "bottom-right" }, { label: "Bottom left", value: "bottom-left" }, { label: "Center (with overlay)", value: "center" }]} value={design.position} onChange={(v) => updateDesign({ position: v })} details="Only for the pop-up. Inline surveys fill the space of the block." disabled={isSubmitting} />
                <s-grid gridTemplateColumns="1fr 1fr" gap="small-200" alignItems="end">
                  <Select label="Show pop-up" options={[{ label: "Right away", value: "immediate" }, { label: "After a delay", value: "delay" }, { label: "After scrolling", value: "scroll" }, { label: "When leaving the page", value: "exit" }]} value={design.trigger} onChange={(v) => updateDesign({ trigger: v })} disabled={isSubmitting} />
                  {(design.trigger === "delay" || design.trigger === "scroll") && (
                    <NumberField label={design.trigger === "delay" ? "Seconds" : "Scroll percent"} min={0} max={design.trigger === "delay" ? 600 : 100} value={String(design.triggerValue)}
                      onChange={(v) => { const n = Number(v); if (v !== "" && Number.isFinite(n)) updateDesign({ triggerValue: n }); }} disabled={isSubmitting} />
                  )}
                </s-grid>
                <Select label="If a visitor closes it" options={[{ label: "Show again after a week", value: "week" }, { label: "Show again next visit (new session)", value: "session" }, { label: "Show on every page view", value: "always" }]} value={design.frequency} onChange={(v) => updateDesign({ frequency: v })} details="Visitors who finish the survey never see it again." disabled={isSubmitting} />
              </s-stack>

              {/* Live preview of the storefront widget (uses the merchant's own colours on purpose) */}
              <s-stack gap="small-200">
                <s-text type="strong">Preview</s-text>
                <div style={{ background: "#eef0f4", borderRadius: 12, padding: 20, minHeight: 260, display: "flex", alignItems: design.position === "center" ? "center" : "flex-end", justifyContent: design.position === "bottom-left" ? "flex-start" : design.position === "center" ? "center" : "flex-end" }}>
                  <div style={{
                    width: "100%", maxWidth: 320, padding: design.layout === "flat" ? 8 : 18, background: design.background, color: design.text, borderRadius: design.radius,
                    border: design.layout === "flat" ? "none" : "1px solid rgba(0,0,0,0.12)", boxShadow: design.layout === "flat" ? "none" : "0 8px 28px rgba(0,0,0,0.12)",
                    fontFamily: { inherit: "inherit", system: "-apple-system, Segoe UI, Roboto, sans-serif", serif: "Georgia, serif", mono: "ui-monospace, Menlo, monospace" }[design.font],
                  }}>
                    <div style={{ fontSize: 12, opacity: 0.65, marginBottom: 6 }}>Question 1 of 3</div>
                    <div style={{ height: 4, borderRadius: 2, background: "rgba(0,0,0,0.08)", marginBottom: 12, overflow: "hidden" }}><div style={{ width: "33%", height: "100%", background: design.accent }} /></div>
                    <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 12 }}>{questions[0]?.text || "How did you hear about us?"}</div>
                    {["Google search", "Friend or family", "Instagram"].map((label, i) => (
                      <div key={label} style={{ padding: "9px 12px", marginBottom: 8, fontSize: 14, borderRadius: Math.max(design.radius - 4, 0), border: `1px solid ${i === 1 ? design.accent : "rgba(0,0,0,0.2)"}`, background: i === 1 ? design.accent : "transparent", color: i === 1 ? "#ffffff" : design.text }}>{label}</div>
                    ))}
                    <div style={{ display: "inline-block", padding: "9px 16px", fontSize: 14, fontWeight: 600, color: "#fff", background: design.accent, borderRadius: Math.max(design.radius - 4, 0) }}>Next</div>
                  </div>
                </div>
                <s-text color="subdued">The thank-you page form uses Shopify's checkout style, so these colors apply to storefront surveys only.</s-text>
              </s-stack>
            </s-grid>
          </s-query-container>
        </s-section>
      )}

      {/* ── Thank-you page design ── */}
      {showsOnThankYou && !designAllowed && (
        <s-banner tone="info" heading="Thank-you page design and texts are on the Pro plan">
          Change the colors, styles and every text of the survey on the thank-you page. Your survey keeps its current look until then.
          <s-button slot="secondary-actions" variant="secondary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
        </s-banner>
      )}
      {showsOnThankYou && (
        <CheckoutStyleEditor
          value={design.checkout}
          onChange={(patch) => setDesign((prev) => ({ ...prev, checkout: { ...prev.checkout, ...patch } }))}
          disabled={isSubmitting || !designAllowed}
          sampleQuestion={questions[0]}
          reward={reward.enabled ? reward : null}
        />
      )}

      {/* ── Who sees this survey ── */}
      <s-section heading="Who sees this survey">
        <s-stack gap="base">
          <s-paragraph color="subdued">With several surveys, the most specific match wins. A survey for "Every order" is used when no other survey matches.</s-paragraph>
          {showsOnStorefront && (
            <s-banner tone="info">On storefront pages, product and collection rules match the page the visitor is viewing, the country rule uses their country, and the minimum amount uses their cart total.</s-banner>
          )}
          <Select
            label="Show this survey for"
            options={placement === "storefront" ? STOREFRONT_TARGET_TYPES : TARGET_TYPES}
            value={targetType}
            onChange={(v) => { if (v !== targetType) { setTargetType(v); setTargetItems([]); clearValidation(); } }}
            disabled={isSubmitting}
          />

          {(targetType === "product" || targetType === "collection") && (
            <s-stack gap="small-200">
              <s-box>
                <s-button variant="secondary" icon={targetType === "collection" ? "collection" : "product"} disabled={bool(isSubmitting)} onClick={pickResources}>
                  {targetItems.length > 0 ? `Change ${targetType}s` : `Select ${targetType}s`}
                </s-button>
              </s-box>
              {targetItems.length > 0 && (
                <s-stack direction="inline" gap="small-200">
                  {targetItems.map((item) => <s-chip key={item.id}>{item.title}</s-chip>)}
                </s-stack>
              )}
            </s-stack>
          )}

          {targetType === "country" && (
            <TextField label="Country codes" value={countriesText} onChange={setCountriesText} autocomplete="off" placeholder="US, IN, GB" details="Two-letter country codes, separated by commas." disabled={isSubmitting} />
          )}

          {targetType === "min_total" && (
            <NumberField label="Minimum order total" value={minTotal} onChange={setMinTotal} min={0} details="In your store currency. Orders at or above this amount see the survey." disabled={isSubmitting} />
          )}
        </s-stack>
      </s-section>

      {/* ── Reward ── */}
      <s-section heading="Reward">
        <s-stack gap="base">
          <Switch
            label="Give a discount code when a customer finishes the survey"
            details="A thank-you for their time. It usually gets you more answers."
            checked={reward.enabled}
            onChange={(on) => updateReward({ enabled: on })}
            disabled={isSubmitting || (!rewardOnPlan && !reward.enabled)}
          />

          {rewardOnPlan === false && !reward.enabled && (
            <s-banner tone="info" heading="Rewards on more surveys are on the Pro plan">
              {`The ${PLAN_LABELS[planName] ?? planName} plan gives a reward discount code on 1 survey, and another survey already has one. Upgrade to Pro to add rewards to every survey.`}
              <s-button slot="secondary-actions" variant="secondary" onClick={() => navigate("/app/settings/plan")}>See plans</s-button>
            </s-banner>
          )}

          {reward.enabled && !discountsAllowed && (
            <s-banner tone="warning" heading="Allow the app to create discount codes">
              Rewards need permission to create discount codes in your store. Nothing else changes.
              <s-button slot="secondary-actions" loading={bool(scopeRequesting)} disabled={bool(isSubmitting)} onClick={allowDiscounts}>
                Allow discount codes
              </s-button>
            </s-banner>
          )}
          {scopeError && <s-banner tone="critical">{scopeError}</s-banner>}

          {reward.enabled && (
            <>
              <s-grid gridTemplateColumns="1fr 1fr" gap="base">
                <Select
                  label="Discount type"
                  options={[{ label: "Percentage off", value: "percentage" }, { label: "Fixed amount off", value: "fixed" }]}
                  value={reward.type}
                  onChange={(v) => updateReward({ type: v })}
                  disabled={isSubmitting}
                />
                <NumberField
                  label={reward.type === "percentage" ? "Percentage off" : "Amount off (store currency)"}
                  value={reward.value}
                  onChange={(v) => updateReward({ value: v })}
                  min={0}
                  max={reward.type === "percentage" ? 100 : undefined}
                  suffix={reward.type === "percentage" ? "%" : undefined}
                  disabled={isSubmitting}
                />
                <NumberField
                  label="Code is valid for (days)"
                  value={reward.days}
                  onChange={(v) => updateReward({ days: v })}
                  min={1}
                  max={365}
                  disabled={isSubmitting}
                />
                <TextField
                  label="Code prefix"
                  value={reward.prefix}
                  onChange={(v) => updateReward({ prefix: v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) })}
                  details={`Codes look like ${reward.prefix ? `${reward.prefix}-` : ""}7KQ2M9XA`}
                  autocomplete="off"
                  disabled={isSubmitting}
                />
              </s-grid>
              <s-unordered-list>
                <s-list-item>Each code works once, on the whole order, and does not combine with other discounts.</s-list-item>
                <s-list-item>Thank-you page: every order gets one code.</s-list-item>
                <s-list-item>Storefront: only logged-in customers get a code, and it works only for their account.</s-list-item>
                <s-list-item>Codes appear in Shopify admin under Discounts, named "Survey reward".</s-list-item>
              </s-unordered-list>
            </>
          )}
        </s-stack>
      </s-section>

      {/* ── Bottom save (long form) ── */}
      <s-stack direction="inline" justifyContent="end" gap="small-200">
        <s-button variant="secondary" disabled={bool(isSubmitting)} onClick={() => navigate("/app/analytics")}>{t("cancel")}</s-button>
        <s-button variant="primary" loading={bool(isSubmitting)} onClick={handleSave}>{saveLabel}</s-button>
      </s-stack>

      {/* ── Aside: status + plan ── */}
      <Aside>
        <AsideCard heading="Status">
          <s-stack gap="base">
            <Switch label="Survey is on" details="Customers can see it" checked={isActive} onChange={setIsActive} disabled={isSubmitting} />
            <DateField label="Start date (optional)" value={startsAt} onChange={setStartsAt} details="Leave empty to start right away." disabled={isSubmitting} />
            <DateField label="End date (optional)" value={endsAt} onChange={setEndsAt} details="Leave empty to run until you turn it off." disabled={isSubmitting} />
          </s-stack>
        </AsideCard>

        <AsideCard heading="Plan">
          <s-stack gap="small-200">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-text type="strong">{`${PLAN_LABELS[planName]} ${t("plan_label")}`}</s-text>
              <s-badge tone={planName === "free" ? "neutral" : "success"}>{questionLimit === null ? t("unlimited_questions") : `${questionLimit} ${t("questions_per_survey_label")}`}</s-badge>
            </s-stack>
            <s-text color="subdued">{shop}</s-text>
            <s-button variant="secondary" onClick={() => navigate("/app/settings/plan")}>{t("manage_plan")}</s-button>
          </s-stack>
        </AsideCard>
      </Aside>

      {/* ── AI modal ── */}
      <Modal
        id="ai-suggest-modal"
        open={aiSuggestModalOpen}
        onClose={closeAiModal}
        heading={`${t("ai_suggest_title")} (${aiLanguageLabel})`}
        size="large"
        primaryAction={{ content: selectedSuggestions.length > 0 ? t("add_questions_btn", { n: selectedSuggestions.length }) : t("select_questions_below"), onAction: handleAddSuggestedQuestions, disabled: selectedSuggestions.length === 0 || aiLoading }}
        secondaryActions={[{ content: t("cancel"), onAction: closeAiModal, disabled: aiLoading }]}
      >
        <s-stack gap="base">
          {aiLoading && (
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-spinner accessibilityLabel="Generating questions" />
              <s-stack gap="small-300">
                <s-text type="strong">{t("ai_generating", { lang: aiLanguageLabel })}</s-text>
                <s-text color="subdued">{t("ai_wait")}</s-text>
              </s-stack>
            </s-stack>
          )}
          {aiError && !aiLoading && (
            <s-banner tone="critical">
              {aiError}
              <s-button slot="secondary-actions" variant="secondary" onClick={handleAISuggest}>Try again</s-button>
            </s-banner>
          )}
          {!aiLoading && aiSuggestions.length > 0 && (
            <s-stack gap="base">
              {aiSource === "templates" ? (
                <s-banner tone="info">
                  {`Popular post-purchase questions in ${aiLanguageLabel}. Pick the ones you like and edit them as you wish.`}
                </s-banner>
              ) : (
                <s-banner tone="success">
                  {`${t("ai_generated", { count: aiSuggestions.length, lang: aiLanguageLabel })} ${aiStoreName ? t("ai_for_store", { store: aiStoreName }) : t("ai_for_your_store")}`}
                </s-banner>
              )}
              <s-stack direction="inline" gap="small-200" alignItems="center" justifyContent="space-between">
                <s-text type="strong">{t("selected_of", { sel: selectedSuggestions.length, total: aiSuggestions.length })}</s-text>
                <s-button variant="secondary" onClick={handleSelectAll}>
                  {selectedSuggestions.length === aiSuggestions.length ? t("deselect_all") : t("select_all")}
                </s-button>
              </s-stack>
              {aiSuggestions.map((suggestion, idx) => {
                const type = suggestion.type || "single";
                const opts = suggestion.type === "conditional" ? `${condLabels.yes} / ${condLabels.no}`
                  : suggestion.type === "textBox" ? t("customer_will_type")
                  : (suggestion.options || []).map((o) => (typeof o === "string" ? o : o.text)).join(", ");
                return (
                  <s-box key={idx} padding="base" borderRadius="base" border="base">
                    <Checkbox
                      label={suggestion.text}
                      details={`${AI_TYPE_LABELS[type] ?? "Single choice"}${opts ? ` · ${opts}` : ""}`}
                      checked={selectedSuggestions.includes(idx)}
                      onChange={(on) => setSuggestionSelected(idx, on)}
                    />
                  </s-box>
                );
              })}
              {questionLimit !== null && selectedSuggestions.length > (questionLimit - questions.length) && (
                <s-banner tone="warning">{t("can_only_add", { n: Math.max(0, questionLimit - questions.length), plan: PLAN_LABELS[planName] })}</s-banner>
              )}
            </s-stack>
          )}
        </s-stack>
      </Modal>
    </s-page>
  );
}
