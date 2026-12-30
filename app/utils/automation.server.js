// Runs the shop's automations for a finished thank-you page survey: answer tags on the order and
// the customer (Pro and Advanced), and the Shopify Flow "Survey completed" trigger (every plan,
// only while a workflow uses it). Called in the background after the answer is saved, and only
// for a response that came from a verified checkout of the shop (see app.proxy.jsx).
//
// Docs: tagsAdd https://shopify.dev/docs/api/admin-graphql/latest/mutations/tagsAdd
//       flowTriggerReceive https://shopify.dev/docs/api/admin-graphql/latest/mutations/flowTriggerReceive
//       lifecycle https://shopify.dev/docs/apps/build/flow/track-lifecycle-events

import prisma from "../db.server";
import { unauthenticated } from "../shopify.server";
import { planAllows } from "../config/plans";
import { getShopPlanFromDB } from "./planUtils";
import { buildAnswerTags, buildFlowPayload, cleanPrefix, FLOW_TRIGGER_HANDLE, TAG_SCOPES, withoutNewFlowFields } from "./automation";

export { TAG_SCOPES };
const ORDER_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // only orders placed in the last 3 days are tagged
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ORDER_QUERY = `#graphql
  query AutomationOrder($id: ID!) {
    order(id: $id) { id createdAt customer { id } }
  }`;

const TAGS_ADD = `#graphql
  mutation AutomationTagsAdd($id: ID!, $tags: [String!]!) {
    tagsAdd(id: $id, tags: $tags) { userErrors { field message } }
  }`;

const FLOW_TRIGGER = `#graphql
  mutation AutomationFlowTrigger($handle: String, $payload: JSON) {
    flowTriggerReceive(handle: $handle, payload: $payload) { userErrors { field message } }
  }`;

/** The shop's automation settings, or the defaults when nothing is saved yet. */
export async function getAutomationSettings(shop) {
  const row = await prisma.shopAutomation.findUnique({ where: { shop } });
  return {
    tagOrders: row?.tagOrders ?? false,
    tagCustomers: row?.tagCustomers ?? false,
    tagPrefix: cleanPrefix(row?.tagPrefix),
    flowEnabled: row?.flowEnabled ?? false,
    flowEventAt: row?.flowEventAt ?? null,
  };
}


/**
 * Applies one Flow lifecycle callback. A callback older than the last one applied is ignored, as the
 * docs ask; one without a valid timestamp can't be ordered, so it is applied. Returns true when applied.
 */
export async function applyFlowLifecycle({ shop, enabled, timestamp }) {
  const at = timestamp ? new Date(timestamp) : null;
  const hasTime = at !== null && !Number.isNaN(at.getTime());
  const when = hasTime ? at : new Date();
  const row = await prisma.shopAutomation.findUnique({ where: { shop } });
  if (hasTime && row?.flowEventAt && row.flowEventAt > when) return false;
  await prisma.shopAutomation.upsert({
    where: { shop },
    update: { flowEnabled: Boolean(enabled), flowEventAt: when },
    create: { shop, flowEnabled: Boolean(enabled), flowEventAt: when },
  });
  return true;
}

async function graphql(admin, query, variables) {
  const res = await admin.graphql(query, { variables });
  return res.json();
}

/** The order (with its customer) if it belongs to the shop; retried because a new order can take a moment to appear. */
async function loadOrder(admin, orderId) {
  for (const delay of [0, 1500, 3000]) {
    if (delay) await wait(delay);
    try {
      const body = await graphql(admin, ORDER_QUERY, { id: `gid://shopify/Order/${orderId}` });
      if (body?.data?.order?.id) return body.data.order;
    } catch (error) {
      console.error("[automation] order lookup failed:", error?.message || error);
    }
  }
  return null;
}

// A missing permission comes back as a GraphQL error with code ACCESS_DENIED
const isAccessDenied = (body) => (body?.errors ?? []).some((e) => e?.extensions?.code === "ACCESS_DENIED" || /access denied/i.test(e?.message || ""));

const firstError = (body, key) => {
  const errs = body?.data?.[key]?.userErrors ?? [];
  if (errs.length) return errs.map((e) => e.message).join("; ");
  if (body?.errors?.length) return body.errors.map((e) => e.message).join("; ");
  return null;
};

/** Adds tags to an order or customer; returns null or a merchant-facing problem. */
async function addTags(admin, id, tags, what) {
  const body = await graphql(admin, TAGS_ADD, { id, tags });
  if (isAccessDenied(body)) {
    const scope = what === "Order" ? TAG_SCOPES.orders : TAG_SCOPES.customers;
    return `${what} tags need the ${scope} permission. Open Settings > Automations and grant it.`;
  }
  const err = firstError(body, "tagsAdd");
  return err ? `${what} tags: ${err}` : null;
}

/**
 * Tags and Flow for one finished response. Safe to call twice for the same response: the
 * AutomationRun row (unique recordId) makes the second call stop.
 */
export async function runSurveyAutomations({ shop, recordId, orderId }) {
  if (!/^\d+$/.test(String(orderId ?? ""))) return { skipped: "no order" };

  const settings = await getAutomationSettings(shop);
  const plan = await getShopPlanFromDB(shop);
  const tagsOn = planAllows(plan.name, "answerTags") && (settings.tagOrders || settings.tagCustomers);
  if (!tagsOn && !settings.flowEnabled) return { skipped: "nothing to do" };

  // Claim this response first, so a second submit of the same response does nothing
  try {
    await prisma.automationRun.create({ data: { shop, recordId } });
  } catch (error) {
    if (error?.code === "P2002") return { skipped: "already ran" };
    throw error;
  }

  const result = { orderTagged: false, customerTagged: false, flowSent: false, tagCount: 0 };
  const problems = [];
  try {
    const record = await prisma.apiProxyData.findFirst({ where: { id: recordId, shop } });
    if (!record) throw new Error("The survey response was not found.");
    const survey = record.surveyTitle
      ? await prisma.survey.findFirst({ where: { shop, title: record.surveyTitle }, include: { questions: { include: { answers: true } } } })
      : null;
    const questions = survey?.questions ?? [];

    const { admin } = await unauthenticated.admin(shop);
    const order = await loadOrder(admin, orderId);
    if (!order) throw new Error("The order was not found in Shopify.");
    if (Date.now() - new Date(order.createdAt).getTime() > ORDER_MAX_AGE_MS) throw new Error("The order is older than 3 days, so it was not changed.");

    if (tagsOn) {
      let answers = [];
      try { answers = JSON.parse(record.answers || "[]"); } catch (_) { answers = []; }
      const tags = buildAnswerTags({ answers, questions, prefix: settings.tagPrefix });
      result.tagCount = tags.length;
      if (tags.length > 0 && settings.tagOrders) {
        const problem = await addTags(admin, order.id, tags, "Order");
        if (problem) problems.push(problem); else result.orderTagged = true;
      }
      if (tags.length > 0 && settings.tagCustomers && order.customer?.id) {
        const problem = await addTags(admin, order.customer.id, tags, "Customer");
        if (problem) problems.push(problem); else result.customerTagged = true;
      }
    }

    if (settings.flowEnabled) {
      const payload = buildFlowPayload({ orderId, record, questions });
      let err = firstError(await graphql(admin, FLOW_TRIGGER, { handle: FLOW_TRIGGER_HANDLE, payload }), "flowTriggerReceive");
      if (err) {
        // Flow may still have the trigger without the newer fields: send the older payload once
        const retryErr = firstError(await graphql(admin, FLOW_TRIGGER, { handle: FLOW_TRIGGER_HANDLE, payload: withoutNewFlowFields(payload) }), "flowTriggerReceive");
        if (!retryErr) err = null;
      }
      if (err) problems.push(`Shopify Flow: ${err}`); else result.flowSent = true;
    }
  } catch (error) {
    problems.push(error?.message || String(error));
  }

  const message = problems.length ? problems.join(" ").slice(0, 1000) : null;
  await prisma.automationRun.update({ where: { recordId }, data: { ...result, error: message } }).catch(() => {});
  if (message) console.warn(`[automation] response ${recordId} for ${shop}: ${message}`);
  else console.log(`[automation] response ${recordId} for ${shop}: tags ${result.tagCount}, order ${result.orderTagged}, customer ${result.customerTagged}, flow ${result.flowSent}`);
  return { ...result, error: message };
}

/** Fire and forget: the answer is already saved; automations must never slow down or break it. */
export function queueSurveyAutomations(args) {
  runSurveyAutomations(args).catch((error) => console.error("[automation] failed:", error?.message || error));
}
