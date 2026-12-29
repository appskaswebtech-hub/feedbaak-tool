// Shared (client + server): survey reward settings — a discount code given when a survey is finished.

export const DEFAULT_REWARD = { enabled: false, type: "percentage", value: 10, days: 30, prefix: "THANKS", currency: null };

export function sanitizeReward(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const type = r.type === "fixed" ? "fixed" : "percentage";
  let value = Number(r.value);
  if (!Number.isFinite(value) || value < 0) value = 0;
  if (type === "percentage") value = Math.min(100, value);
  value = Math.round(value * 100) / 100;
  let days = Math.round(Number(r.days));
  if (!Number.isFinite(days) || days < 1) days = DEFAULT_REWARD.days;
  days = Math.min(365, days);
  const prefix = String(r.prefix ?? DEFAULT_REWARD.prefix).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  // Shop currency (ISO code) that a fixed-amount discount is created in; shown to customers with the amount
  const currency = /^[A-Z]{3}$/.test(String(r.currency ?? "")) ? String(r.currency) : null;
  return { enabled: r.enabled === true, type, value, days, prefix, currency };
}

export function parseReward(text) {
  try { return sanitizeReward(text ? JSON.parse(text) : null); } catch (_) { return sanitizeReward(null); }
}

/** A reward that can actually be issued */
export const rewardIsLive = (reward) => reward.enabled && reward.value > 0;

/**
 * Can this survey give a reward when the plan allows `limit` reward surveys (a number or
 * Infinity)? `surveys` are the store's surveys ({ id, reward }); `surveyId` is the one being
 * saved (null for a new survey). A survey that already gives a reward always keeps it, also
 * after a downgrade, so saving it never breaks.
 */
export function rewardAllowedOnPlan(limit, surveys, surveyId) {
  if (limit === Infinity) return true;
  const ids = (surveys || []).filter((s) => parseReward(s.reward).enabled).map((s) => s.id);
  if (surveyId && ids.includes(surveyId)) return true;
  return ids.filter((id) => id !== surveyId).length < limit;
}
