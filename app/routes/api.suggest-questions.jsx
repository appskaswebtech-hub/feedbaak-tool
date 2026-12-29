// app/routes/api.suggest-questions.jsx
// "AI Suggest Questions" in the survey editor.
// Uses the AI provider from app/utils/ai.server.js. When AI is not set up or fails,
// it answers with ready-made questions in the survey's language, so the button always works.

import { json } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { getShopPlanFromDB } from "../utils/planUtils";
import { questionLimitFor } from "../config/plans";
import { generateJSON, aiReady, AiError } from "../utils/ai.server";

const MAX_SUGGESTIONS = 8; // never more than the plan's questions per survey

const LANGUAGE_CONFIG = {
  en: { label: "English", yesNo: ["Yes", "No"], fallbackOptions: ["Excellent", "Good", "Average", "Poor"] },
  fr: { label: "French", yesNo: ["Oui", "Non"], fallbackOptions: ["Excellent", "Bien", "Moyen", "Mauvais"] },
  es: { label: "Spanish", yesNo: ["Sí", "No"], fallbackOptions: ["Excelente", "Bueno", "Regular", "Malo"] },
  it: { label: "Italian", yesNo: ["Sì", "No"], fallbackOptions: ["Eccellente", "Buono", "Nella media", "Scarso"] },
  de: { label: "German", yesNo: ["Ja", "Nein"], fallbackOptions: ["Ausgezeichnet", "Gut", "Durchschnittlich", "Schlecht"] },
};

// Ready-made post-purchase questions, used when AI is not available.
const TEMPLATE_QUESTIONS = {
  en: [
    { text: "How did you hear about us?", type: "single", options: ["Google search", "Instagram", "Facebook", "TikTok", "Friend or family", "Other"] },
    { text: "How would you rate your shopping experience?", type: "single", options: ["Excellent", "Good", "Average", "Poor"] },
    { text: "Is this your first order with us?", type: "conditional", options: ["Yes", "No"] },
    { text: "What made you choose us today?", type: "multiChoice", options: ["Product quality", "Price", "Fast shipping", "Reviews", "Brand values"] },
    { text: "How easy was it to find what you were looking for?", type: "single", options: ["Very easy", "Easy", "Somewhat difficult", "Difficult"] },
    { text: "How likely are you to buy from us again?", type: "single", options: ["Very likely", "Likely", "Not sure", "Unlikely"] },
    { text: "Did you find everything you were looking for?", type: "conditional", options: ["Yes", "No"] },
    { text: "Is there anything we could do better?", type: "textBox", options: [] },
  ],
  fr: [
    { text: "Comment avez-vous entendu parler de nous ?", type: "single", options: ["Recherche Google", "Instagram", "Facebook", "TikTok", "Un ami ou un proche", "Autre"] },
    { text: "Comment évaluez-vous votre expérience d'achat ?", type: "single", options: ["Excellente", "Bonne", "Moyenne", "Mauvaise"] },
    { text: "Est-ce votre première commande chez nous ?", type: "conditional", options: ["Oui", "Non"] },
    { text: "Pourquoi nous avez-vous choisis aujourd'hui ?", type: "multiChoice", options: ["Qualité des produits", "Prix", "Livraison rapide", "Avis clients", "Valeurs de la marque"] },
    { text: "Avez-vous trouvé facilement ce que vous cherchiez ?", type: "single", options: ["Très facilement", "Facilement", "Assez difficilement", "Difficilement"] },
    { text: "Quelle est la probabilité que vous achetiez à nouveau chez nous ?", type: "single", options: ["Très probable", "Probable", "Je ne sais pas", "Peu probable"] },
    { text: "Avez-vous trouvé tout ce que vous cherchiez ?", type: "conditional", options: ["Oui", "Non"] },
    { text: "Que pourrions-nous améliorer ?", type: "textBox", options: [] },
  ],
  es: [
    { text: "¿Cómo nos conociste?", type: "single", options: ["Búsqueda en Google", "Instagram", "Facebook", "TikTok", "Un amigo o familiar", "Otro"] },
    { text: "¿Cómo valorarías tu experiencia de compra?", type: "single", options: ["Excelente", "Buena", "Regular", "Mala"] },
    { text: "¿Es tu primer pedido con nosotros?", type: "conditional", options: ["Sí", "No"] },
    { text: "¿Por qué nos elegiste hoy?", type: "multiChoice", options: ["Calidad del producto", "Precio", "Envío rápido", "Reseñas", "Valores de la marca"] },
    { text: "¿Qué tan fácil fue encontrar lo que buscabas?", type: "single", options: ["Muy fácil", "Fácil", "Algo difícil", "Difícil"] },
    { text: "¿Qué probabilidad hay de que vuelvas a comprarnos?", type: "single", options: ["Muy probable", "Probable", "No estoy seguro", "Poco probable"] },
    { text: "¿Encontraste todo lo que buscabas?", type: "conditional", options: ["Sí", "No"] },
    { text: "¿Hay algo que podamos mejorar?", type: "textBox", options: [] },
  ],
  it: [
    { text: "Come ci hai conosciuto?", type: "single", options: ["Ricerca Google", "Instagram", "Facebook", "TikTok", "Un amico o familiare", "Altro"] },
    { text: "Come valuteresti la tua esperienza di acquisto?", type: "single", options: ["Eccellente", "Buona", "Nella media", "Scarsa"] },
    { text: "È il tuo primo ordine da noi?", type: "conditional", options: ["Sì", "No"] },
    { text: "Perché ci hai scelto oggi?", type: "multiChoice", options: ["Qualità del prodotto", "Prezzo", "Spedizione veloce", "Recensioni", "Valori del marchio"] },
    { text: "Quanto è stato facile trovare ciò che cercavi?", type: "single", options: ["Molto facile", "Facile", "Abbastanza difficile", "Difficile"] },
    { text: "Quanto è probabile che acquisterai di nuovo da noi?", type: "single", options: ["Molto probabile", "Probabile", "Non so", "Poco probabile"] },
    { text: "Hai trovato tutto ciò che cercavi?", type: "conditional", options: ["Sì", "No"] },
    { text: "C'è qualcosa che potremmo migliorare?", type: "textBox", options: [] },
  ],
  de: [
    { text: "Wie haben Sie von uns erfahren?", type: "single", options: ["Google-Suche", "Instagram", "Facebook", "TikTok", "Freunde oder Familie", "Sonstiges"] },
    { text: "Wie bewerten Sie Ihr Einkaufserlebnis?", type: "single", options: ["Ausgezeichnet", "Gut", "Durchschnittlich", "Schlecht"] },
    { text: "Ist das Ihre erste Bestellung bei uns?", type: "conditional", options: ["Ja", "Nein"] },
    { text: "Warum haben Sie sich heute für uns entschieden?", type: "multiChoice", options: ["Produktqualität", "Preis", "Schneller Versand", "Bewertungen", "Markenwerte"] },
    { text: "Wie einfach war es, das Gesuchte zu finden?", type: "single", options: ["Sehr einfach", "Einfach", "Etwas schwierig", "Schwierig"] },
    { text: "Wie wahrscheinlich ist es, dass Sie wieder bei uns kaufen?", type: "single", options: ["Sehr wahrscheinlich", "Wahrscheinlich", "Weiß nicht", "Unwahrscheinlich"] },
    { text: "Haben Sie alles gefunden, was Sie gesucht haben?", type: "conditional", options: ["Ja", "Nein"] },
    { text: "Was könnten wir besser machen?", type: "textBox", options: [] },
  ],
};

const QUESTION_TYPES = ["single", "multiChoice", "conditional", "textBox"];

const SUGGESTION_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          type: { type: "string", enum: QUESTION_TYPES },
          options: { type: "array", items: { type: "string" } },
        },
        required: ["text", "type", "options"],
        additionalProperties: false,
      },
    },
  },
  required: ["questions"],
  additionalProperties: false,
};

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const shop = session.shop;

  const body = await request.json().catch(() => ({}));
  const lang = LANGUAGE_CONFIG[body?.lang] ? body.lang : "en";
  const langConfig = LANGUAGE_CONFIG[lang];

  const plan = await getShopPlanFromDB(shop);
  const planName = plan.name ?? "free";
  const questionCount = Math.min(MAX_SUGGESTIONS, questionLimitFor(planName));

  const base = { planName, questionCount, language: lang, languageLabel: langConfig.label };
  const templates = () =>
    json({
      ...base,
      source: "templates",
      storeName: "",
      questions: TEMPLATE_QUESTIONS[lang].slice(0, questionCount),
    });

  if (!aiReady()) return templates();

  // Store context for better questions (name, description, product types)
  let storeName = "Online Store";
  let storeDescription = "";
  let productTypes = "general products";
  try {
    const response = await admin.graphql(`#graphql
      query SuggestShopInfo {
        shop { name description productTypes(first: 10) { edges { node } } }
      }`);
    const { data } = await response.json();
    storeName = data?.shop?.name || storeName;
    storeDescription = data?.shop?.description || "";
    productTypes = (data?.shop?.productTypes?.edges ?? []).map((e) => e.node).filter(Boolean).join(", ") || productTypes;
  } catch (e) {
    console.error("[suggest-questions] shop info failed:", e?.message || e);
  }

  const system =
    "You write short, friendly post-purchase survey questions for Shopify stores. " +
    "Questions are shown on the thank-you page right after checkout, so they must be quick to answer. " +
    "Mix the question types, put the most useful question first, and avoid asking for personal data.";

  const prompt = `Store name: ${storeName}
Store description: ${storeDescription || "(none)"}
Product types: ${productTypes}

Write exactly ${questionCount} survey questions in ${langConfig.label}. All question text and options must be in ${langConfig.label}.
Types:
- "single": one answer from 3-5 options
- "multiChoice": several answers from 3-5 options
- "conditional": a Yes/No question; options must be exactly ["${langConfig.yesNo[0]}", "${langConfig.yesNo[1]}"]
- "textBox": the customer types an answer; options must be []`;

  try {
    const { data } = await generateJSON({ system, prompt, schema: SUGGESTION_SCHEMA, maxTokens: 4000 });
    const questions = cleanQuestions(data?.questions, questionCount, langConfig);
    if (questions.length === 0) return templates();
    console.log(`[suggest-questions] shop=${shop} lang=${lang} plan=${planName} count=${questions.length}`);
    return json({ ...base, source: "ai", storeName, questions });
  } catch (err) {
    if (!(err instanceof AiError)) console.error("[suggest-questions] unexpected:", err);
    else console.error(`[suggest-questions] AI ${err.code}; showing ready-made questions`);
    return templates();
  }
};

// Keep only valid questions and enforce the options each type needs.
function cleanQuestions(list, limit, langConfig) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((q) => q && typeof q.text === "string" && q.text.trim())
    .slice(0, limit)
    .map((q) => {
      const type = QUESTION_TYPES.includes(q.type) ? q.type : "single";
      let options = Array.isArray(q.options)
        ? q.options.map((o) => String(o ?? "").trim()).filter(Boolean).slice(0, 6)
        : [];
      if (type === "conditional") options = [...langConfig.yesNo];
      else if (type === "textBox") options = [];
      else if (options.length < 2) options = [...langConfig.fallbackOptions];
      return { text: q.text.trim().slice(0, 250), type, options };
    });
}
