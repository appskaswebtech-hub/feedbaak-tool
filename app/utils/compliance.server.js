/**
 * Mandatory compliance webhooks (GDPR / CCPA):
 * https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance
 *
 * Personal data this app stores: ApiProxyData.email and ApiProxyData.orderId (one row per survey response).
 * Survey answers are kept for the merchant's reports, without anything that ties them to a person.
 * Every function is idempotent: Shopify may deliver the same webhook more than once.
 */

const REDACTED_EMAIL = "Redacted";

function orderIdsFrom(list) {
  return (Array.isArray(list) ? list : [])
    .map((id) => String(id ?? "").match(/\d+/g)?.pop() ?? "")
    .filter((id) => /^\d+$/.test(id));
}

function customerFilter(shop, payload) {
  const orderIds = orderIdsFrom(payload?.orders_to_redact ?? payload?.orders_requested);
  const email = String(payload?.customer?.email ?? "").trim();
  const or = [];
  if (orderIds.length) or.push({ orderId: { in: orderIds } });
  if (email.includes("@")) or.push({ email });
  return or.length ? { shop, OR: or } : null;
}

/** customers/data_request: the app has nothing to send by itself; it reports how many rows exist. */
export async function handleCustomerDataRequest(db, shop, payload) {
  const where = customerFilter(shop, payload);
  const count = where ? await db.apiProxyData.count({ where }) : 0;
  return { responses: count };
}

/** customers/redact: removes the customer's email and order link from their survey responses. */
export async function handleCustomerRedact(db, shop, payload) {
  const where = customerFilter(shop, payload);
  if (!where) return { redacted: 0 };
  const result = await db.apiProxyData.updateMany({
    where,
    data: { email: REDACTED_EMAIL, orderId: null },
  });
  return { redacted: result.count };
}

/**
 * shop/redact: sent 48 hours after the app was uninstalled. Deletes everything stored for the shop.
 * Safety: app/uninstalled deletes the shop's sessions, so a session that still exists means the shop
 * has installed the app again (or was uninstalled before that webhook existed): nothing is deleted then.
 */
export async function handleShopRedact(db, shop) {
  const sessions = await db.session.count({ where: { shop } });
  if (sessions > 0) return { skipped: true, reason: "shop still has a session" };

  const [answers, questions, surveys, responses, setups, plans] = await db.$transaction([
    db.answer.deleteMany({ where: { question: { survey: { shop } } } }),
    db.question.deleteMany({ where: { survey: { shop } } }),
    db.survey.deleteMany({ where: { shop } }),
    db.apiProxyData.deleteMany({ where: { shop } }),
    db.shopSetup.deleteMany({ where: { shop } }),
    db.shopPlan.deleteMany({ where: { shop } }),
  ]);
  // Connected integrations (Klaviyo key). Separate, so a missing table can never block the redaction above.
  let integrations = 0;
  try {
    integrations = (await db.shopIntegration.deleteMany({ where: { shop } })).count;
  } catch (error) {
    console.error("[webhook] shop/redact: could not delete integrations:", error?.message || error);
  }
  // Saved AI insight reports (they quote answer texts). Separate for the same reason.
  let insights = 0;
  try {
    insights = (await db.surveyInsight.deleteMany({ where: { shop } })).count;
  } catch (error) {
    console.error("[webhook] shop/redact: could not delete insights:", error?.message || error);
  }
  // Automation settings and run history. Separate for the same reason.
  let automations = 0;
  try {
    const [settings, runs] = await db.$transaction([
      db.shopAutomation.deleteMany({ where: { shop } }),
      db.automationRun.deleteMany({ where: { shop } }),
    ]);
    automations = settings.count + runs.count;
  } catch (error) {
    console.error("[webhook] shop/redact: could not delete automations:", error?.message || error);
  }
  return {
    skipped: false,
    answers: answers.count,
    questions: questions.count,
    surveys: surveys.count,
    responses: responses.count,
    setups: setups.count,
    plans: plans.count,
    integrations,
    insights,
    automations,
  };
}
