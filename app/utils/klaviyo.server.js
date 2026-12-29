// Klaviyo API client and the survey-response sync.
// Docs: https://developers.klaviyo.com/en/reference/create_event · /reference/get_accounts · /docs/authenticate_
// Private API key auth ("Klaviyo-API-Key pk_..."), revision header required.
// Scopes the merchant's key needs: accounts:read (to connect) and events:write (to send responses;
// it also creates and updates profiles).

import prisma from "../db.server";
import { decryptSecret } from "./secrets.server";
import { buildSurveyEvent, EMAIL_PATTERN } from "./klaviyo";
import { klaviyoAllowed } from "../config/plans";
import { getShopPlanFromDB } from "./planUtils";

export const KLAVIYO_REVISION = "2026-10-15";
const API_BASE = "https://a.klaviyo.com/api";
const TIMEOUT_MS = 10000;
const MAX_ATTEMPTS = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function klaviyoFetch(apiKey, path, { method = "GET", body } = {}) {
  return fetch(`${API_BASE}/${path}`, {
    method,
    headers: {
      Authorization: `Klaviyo-API-Key ${apiKey}`,
      accept: "application/vnd.api+json",
      revision: KLAVIYO_REVISION,
      ...(body ? { "content-type": "application/vnd.api+json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** First error detail from a Klaviyo error response, without echoing anything sensitive. */
async function errorDetail(res) {
  try {
    const body = await res.json();
    const e = body?.errors?.[0];
    return String(e?.detail || e?.title || "").slice(0, 300);
  } catch (_) {
    return "";
  }
}

/** Merchant-facing explanation for a failed call */
export function describeKlaviyoError(status, detail = "") {
  if (status === 401) return "Klaviyo did not accept the API key. It may have been deleted. Connect again with a new private key.";
  if (status === 403) return "The API key is missing a permission. Create a private key with Accounts: Read and Events: Full access, then connect again.";
  if (status === 429) return "Klaviyo is limiting requests right now. New responses will be sent again automatically.";
  if (status >= 500) return "Klaviyo had a temporary problem.";
  if (status === 0) return "Klaviyo could not be reached.";
  return `Klaviyo returned an error (${status})${detail ? `: ${detail}` : ""}.`;
}

/** Checks a key and returns the Klaviyo account (organization) name. { ok, account } or { ok: false, status, message } */
export async function getKlaviyoAccount(apiKey) {
  try {
    const res = await klaviyoFetch(apiKey, "accounts");
    if (res.ok) {
      const body = await res.json();
      const attrs = body?.data?.[0]?.attributes ?? {};
      const account = attrs?.contact_information?.organization_name || attrs?.contact_information?.default_sender_name || "Klaviyo account";
      return { ok: true, account: String(account).slice(0, 180) };
    }
    const detail = await errorDetail(res);
    return { ok: false, status: res.status, message: describeKlaviyoError(res.status, detail) };
  } catch (error) {
    return { ok: false, status: 0, message: describeKlaviyoError(0) };
  }
}

/**
 * Sends one event. Retries 429 (honouring Retry-After, at most 10 s) and 5xx / network errors with backoff;
 * other 4xx are not retried. Success is 202 (accepted for processing).
 */
export async function sendKlaviyoEvent(apiKey, payload) {
  let last = { ok: false, status: 0, message: describeKlaviyoError(0) };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await klaviyoFetch(apiKey, "events", { method: "POST", body: payload });
    } catch (_) {
      last = { ok: false, status: 0, message: describeKlaviyoError(0) };
      if (attempt < MAX_ATTEMPTS) await sleep(1000 * attempt);
      continue;
    }
    if (res.status === 202 || res.ok) return { ok: true, status: res.status };

    const detail = await errorDetail(res);
    last = { ok: false, status: res.status, message: describeKlaviyoError(res.status, detail) };
    if (res.status === 429 && attempt < MAX_ATTEMPTS) {
      const wait = Math.min(10, Math.max(1, Number(res.headers.get("retry-after")) || attempt));
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && attempt < MAX_ATTEMPTS) {
      await sleep(1000 * attempt);
      continue;
    }
    break; // other 4xx: retrying will not help
  }
  return last;
}

async function noteError(shop, message, pause) {
  await prisma.shopIntegration.update({
    where: { shop },
    data: { klaviyoLastError: message, klaviyoLastErrorAt: new Date(), ...(pause ? { klaviyoEnabled: false } : {}) },
  });
}

/**
 * Sends a finished survey response to the shop's Klaviyo, when the shop has connected Klaviyo and the
 * response has a real email address. Never throws.
 */
export async function syncResponseToKlaviyo({ shop, recordId }) {
  try {
    const integration = await prisma.shopIntegration.findUnique({ where: { shop } });
    if (!integration?.klaviyoEnabled || !integration.klaviyoApiKey) return { skipped: "not connected" };
    // Klaviyo is a Pro and Advanced feature: on Free (for example after a downgrade) nothing is sent.
    const plan = await getShopPlanFromDB(shop);
    if (!klaviyoAllowed(plan.name)) return { skipped: "plan" };

    const record = await prisma.apiProxyData.findFirst({ where: { id: recordId, shop } });
    if (!record) return { skipped: "no response" };
    if (!EMAIL_PATTERN.test(String(record.email ?? "").trim())) return { skipped: "no email" };

    const survey = record.surveyTitle
      ? await prisma.survey.findFirst({
          where: { shop, title: record.surveyTitle },
          include: { questions: { include: { answers: true } } },
        })
      : null;
    const payload = buildSurveyEvent({ record, questions: survey?.questions ?? [] });
    if (!payload) return { skipped: "no answers" };

    const apiKey = decryptSecret(integration.klaviyoApiKey);
    if (!apiKey) {
      await noteError(shop, "The saved Klaviyo key can no longer be read. Connect Klaviyo again.", true);
      return { skipped: "key unreadable" };
    }

    const result = await sendKlaviyoEvent(apiKey, payload);
    if (result.ok) {
      await prisma.shopIntegration.update({
        where: { shop },
        data: { klaviyoLastSyncAt: new Date(), klaviyoSentCount: { increment: 1 } },
      });
      console.log(`[klaviyo] response ${recordId} sent for ${shop}`);
      return { sent: true };
    }
    // A rejected or under-scoped key will keep failing: pause the sync until the merchant fixes it
    await noteError(shop, result.message, result.status === 401 || result.status === 403);
    console.warn(`[klaviyo] response ${recordId} for ${shop} not sent: HTTP ${result.status}`);
    return { sent: false, status: result.status };
  } catch (error) {
    console.error(`[klaviyo] sync failed for ${shop}:`, error?.message || error);
    return { error: true };
  }
}

/** Fire and forget: the survey answer is already saved; Klaviyo must never slow down or break it. */
export function queueKlaviyoSync(args) {
  syncResponseToKlaviyo(args).catch(() => {});
}
