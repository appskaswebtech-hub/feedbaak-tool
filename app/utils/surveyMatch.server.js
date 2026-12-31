import { PrismaClient } from "@prisma/client";
import { unauthenticated } from "../shopify.server";
import { getSurveyStatus } from "./surveyStatus";
import { parseReward, rewardIsLive } from "./reward";
import { canShuffle, shuffleAnswers } from "./shuffle";
import { pageMatch } from "./pageTargets";

const prisma = new PrismaClient();

export const numericId = (gid) => String(gid ?? "").match(/\d+/g)?.pop() ?? "";
export const parseJson = (text) => { try { return text ? JSON.parse(text) : null; } catch (_) { return null; } };

/** Collection ids (numeric strings) that contain any of the given products */
async function collectionIdsForProducts(shop, productIds) {
  if (productIds.length === 0) return new Set();
  try {
    const { admin } = await unauthenticated.admin(shop);
    const response = await admin.graphql(
      `#graphql
      query ProductCollections($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Product { collections(first: 50) { nodes { id } } }
        }
      }`,
      { variables: { ids: productIds.map((id) => `gid://shopify/Product/${id}`) } },
    );
    const body = await response.json();
    const ids = new Set();
    for (const node of body?.data?.nodes ?? []) {
      for (const c of node?.collections?.nodes ?? []) ids.add(numericId(c.id));
    }
    return ids;
  } catch (error) {
    console.error("[survey-match] collection lookup failed:", error.message);
    return new Set();
  }
}

/** Questions in the shape the checkout extension and storefront widget both use */
export function publicSurvey(survey) {
  const reward = parseReward(survey.reward);
  return {
    id: survey.id,
    title: survey.title,
    design: parseJson(survey.design) ?? {},
    // Teaser only; the code itself is created on submit
    reward: rewardIsLive(reward) ? { type: reward.type, value: reward.value, currency: reward.currency } : null,
    questions: survey.questions.map((q) => ({
      id: q.id,
      text: q.text,
      isMultiChoice: q.isMultiChoice,
      isConditional: q.isConditional,
      isTextBox: q.isTextBox,
      questionType: q.questionType,
      branchRules: parseJson(q.branchRules) ?? [],
      // A new random order for every customer when the merchant turned on "Shuffle answer order"
      answers: (q.shuffleOptions && canShuffle(q) ? shuffleAnswers(q.answers) : q.answers)
        .map((a) => ({ id: a.id, text: a.text, haveTextBox: a.haveTextBox })),
    })),
  };
}

/**
 * Picks the survey that fits this shop + context.
 *  placements: which surveys are eligible, e.g. ["thankyou","both"] or ["storefront","both"]
 *  ctx: { productIds: string[], collectionIds: string[], country: string, total: number, page?: string }
 *  Pass `page` for storefront requests so each survey's "pages" setting is checked; with
 *  pageHandle / blogHandle / articleHandle the exact page, blog or article is checked too.
 */
export async function findMatchingSurvey({ shop, placements, ctx }) {
  const surveys = await prisma.survey.findMany({
    where: { shop, placement: { in: placements } },
    include: { questions: { orderBy: { id: "asc" }, include: { answers: { orderBy: { id: "asc" } } } } },
    orderBy: { createdAt: "desc" },
  });

  const now = new Date();
  const live = surveys.filter((s) => getSurveyStatus(s, now) === "active" && s.questions.length > 0);

  const productIds = (ctx.productIds ?? []).map(numericId).filter(Boolean);
  // Collections from the page (storefront) plus, fetched once on first need, the collections of the products
  const collectionIds = new Set((ctx.collectionIds ?? []).map(numericId).filter(Boolean));
  let productCollectionsLoaded = productIds.length === 0;
  const country = String(ctx.country ?? "").toUpperCase();
  const total = Number(ctx.total) || 0;

  // The page the visitor is on (storefront only)
  const pageCtx = ctx.page ? {
    page: ctx.page,
    productId: productIds[0] ?? "",
    collectionId: (ctx.collectionIds ?? []).map(numericId).find(Boolean) ?? "",
    pageHandle: ctx.pageHandle ?? "",
    blogHandle: ctx.blogHandle ?? "",
    articleHandle: ctx.articleHandle ?? "",
  } : null;

  const matches = [];
  const chosenForPage = new Set(); // surveys made for this exact product / collection / page / blog
  for (const survey of live) {
    // Storefront only: is this page one of the survey's pages (type and, if chosen, the exact item)?
    if (pageCtx) {
      const fit = pageMatch(survey.pageTargets, pageCtx);
      if (!fit) continue;
      if (fit === "specific") chosenForPage.add(survey.id);
    }

    const value = parseJson(survey.targetValue);
    let ok = false;
    switch (survey.targetType) {
      case "product":
        ok = Array.isArray(value) && value.some((p) => productIds.includes(numericId(p.id)));
        break;
      case "collection":
        if (!productCollectionsLoaded) {
          productCollectionsLoaded = true;
          for (const cid of await collectionIdsForProducts(shop, productIds)) collectionIds.add(cid);
        }
        ok = Array.isArray(value) && value.some((c) => collectionIds.has(numericId(c.id)));
        break;
      case "country":
        ok = Array.isArray(value) && country !== "" && value.map((c) => String(c).toUpperCase()).includes(country);
        break;
      case "min_total":
        ok = total >= (Number(value?.amount) || 0);
        break;
      default:
        ok = true;
    }
    if (ok) matches.push(survey);
  }

  // Specific rules win over "every order", and a survey made for this exact page wins over one for
  // every page; newest first within each group (the sort is stable and the list is newest first).
  const rank = (s) => (s.targetType !== "all" ? 1 : 0) + (chosenForPage.has(s.id) ? 1 : 0);
  matches.sort((a, b) => rank(b) - rank(a));
  return matches[0] ?? null;
}
