// "Shuffle answer order" for choice questions. Customers tend to pick the first answers they see;
// showing the answers in a random order for each customer removes that bias from the results.
// Answers like "Other" or "None of the above" stay at the end, in their original order.
// Pure function: used when a survey is sent to the thank-you page or the storefront, and in tests.

// "Other" / "None" in the five survey languages
const PINNED_PATTERN = /^(other|others|none|none of the above|something else|autre|autres|aucun|aucune|otro|otra|otros|ninguno|ninguna|altro|altra|altri|nessuno|nessuna|andere|anderes|sonstiges|keine|keiner)\b/i;

/** True for an answer that should stay at the end: it has a text box, or reads like "Other" / "None". */
export function isPinnedAnswer(answer) {
  return Boolean(answer?.haveTextBox) || PINNED_PATTERN.test(String(answer?.text ?? "").trim());
}

/**
 * The answers in a random order (Fisher-Yates), pinned answers last. Returns a new array.
 * random: a function returning [0, 1), injectable for tests.
 */
export function shuffleAnswers(answers, random = Math.random) {
  const list = Array.isArray(answers) ? answers : [];
  const free = list.filter((a) => !isPinnedAnswer(a));
  const pinned = list.filter((a) => isPinnedAnswer(a));
  for (let i = free.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [free[i], free[j]] = [free[j], free[i]];
  }
  return [...free, ...pinned];
}

/** Only single and multiple choice questions can be shuffled (not yes/no, text, rating or NPS). */
export function canShuffle(question) {
  return Boolean(question) && !question.isTextBox && !question.isConditional && !question.questionType;
}
