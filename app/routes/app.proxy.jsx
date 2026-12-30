import { PrismaClient } from "@prisma/client";
import { createRewardCode, orderBelongsToShop } from "../utils/reward.server";
import { parseReward, rewardIsLive } from "../utils/reward";
import { authenticate } from "../shopify.server";
import { queueKlaviyoSync } from "../utils/klaviyo.server";
import { queueSurveyAutomations } from "../utils/automation.server";

const prisma = new PrismaClient();

// CORS headers - defined once, used everywhere
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
  "Access-Control-Max-Age": "86400",
};

// Handle OPTIONS preflight requests (CRITICAL for CORS)
export async function OPTIONS() {
  console.log("✅ OPTIONS request received");
  return new Response(null, {
    status: 204,
    headers: corsHeaders,
  });
}

/**
 * Shop domain from a checkout session token (sent by the thank-you extension with the final submit),
 * or null when the token is missing or invalid. The token is signed with the app secret, so this proves
 * the request comes from a real checkout of that shop. Only the reward code depends on it.
 */
async function verifiedCheckoutShop(request, token) {
  if (!token) return null;
  try {
    const authRequest = new Request(request.url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, "User-Agent": request.headers.get("user-agent") || "" },
    });
    const { sessionToken } = await authenticate.public.checkout(authRequest);
    // dest is the shop domain, with or without "https://"; iss is "https://<shop>/admin"
    const host = (value) => String(value ?? "").trim().replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
    return { dest: host(sessionToken?.dest), iss: host(sessionToken?.iss) };
  } catch (error) {
    console.warn("[reward] checkout session token rejected:", error instanceof Response ? error.status : error?.message);
    return null;
  }
}

/**
 * Handle ALL GET requests with query parameters
 * Multi-tenant version - requires 'shop' parameter
 * 
 * Query params:
 * - shop (REQUIRED): Shop domain for multi-tenancy
 * - shopDomain: Customer's shop domain (optional, for display)
 * - email: Customer email
 * - surveyTitle: Survey title
 * - orderId: Order ID
 * - answers: JSON string of answers
 */
export async function loader({ request }) {
  console.log("✅ GET request received in loader");

  const url = new URL(request.url);
  const shop = url.searchParams.get("shop"); // REQUIRED for multi-tenancy
  const shopDomain = url.searchParams.get("shopDomain");
  const email = (url.searchParams.get("email") || "").trim() || "Guest"; // buyer email is not always available
  const surveyTitle = url.searchParams.get("surveyTitle");
  const orderId = url.searchParams.get("orderId");
  const answersString = url.searchParams.get("answers");
  const complete = url.searchParams.get("complete") === "1"; // last submit of the survey
  const token = url.searchParams.get("token") || ""; // checkout session token, sent with the last submit only

  // Validate shop parameter (CRITICAL for multi-tenancy)
  if (!shop) {
    console.error("❌ Missing required 'shop' parameter");
    return new Response(
      JSON.stringify({
        message: "Failed",
        error: "Missing required 'shop' parameter for multi-tenancy",
        hint: "Include ?shop=mystore.myshopify.com in your request"
      }),
      {
        status: 400,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        }
      }
    );
  }

  // If query params are present, process the data
  if (email && surveyTitle && orderId && answersString) {
    try {
      const answers = JSON.parse(answersString);
      // Customer data (email, answers) is not logged: Shopify protected customer data rules
      console.log("Survey response received:", { shop, orderId, answers: Array.isArray(answers) ? answers.length : 0, complete });

      // Filter out null/undefined values and invalid answers
      const validAnswers = answers.filter(answer => 
        answer !== null && 
        answer !== undefined && 
        answer.questionTitle && 
        answer.questionTitle.trim() !== ''
      );

      // Check if record already exists for THIS SHOP
      const existingRecord = await prisma.apiProxyData.findFirst({
        where: { 
          orderId: orderId,
          shop: shop, // Multi-tenant filter
        },
      });

      // Validate that survey exists in THIS SHOP's database
      const survey = await prisma.survey.findFirst({
        where: {
          title: surveyTitle,
          shop: shop, // Multi-tenant filter
        },
        include: {
          questions: true,
        },
      });

      if (!survey) {
        console.log(`⚠️ Survey "${surveyTitle}" not found for shop: ${shop}`);
        return new Response(
          JSON.stringify({
            message: "Failed",
            error: `Survey "${surveyTitle}" not found for this shop`,
            shop: shop
          }),
          {
            status: 404,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/json",
            }
          }
        );
      }

      // Validate that all questions exist in THIS SHOP's survey
      for (const answer of validAnswers) {
        const question = survey.questions.find(q => q.text === answer.questionTitle);
        if (!question) {
          console.log(`⚠️ An answered question is not in the current version of survey ${survey.id} (shop: ${shop})`);
          // Just log warning, don't throw error
        }
      }

      // Update or create the record with shop association
      let record;
      if (existingRecord) {
        record = await prisma.apiProxyData.update({
          where: { id: existingRecord.id },
          data: {
            email: email,
            surveyTitle: surveyTitle,
            answers: JSON.stringify(validAnswers),
            shopDomain: shopDomain || existingRecord.shopDomain,
          },
        });
        console.log("✅ Updated existing record for orderId:", orderId, "shop:", shop);
      } else {
        record = await prisma.apiProxyData.create({
          data: {
            shop: shop, // CRITICAL: Associate with shop for multi-tenancy
            shopDomain: shopDomain,
            email: email,
            surveyTitle: surveyTitle,
            orderId: orderId,
            answers: JSON.stringify(validAnswers),
          },
        });
        console.log("✅ Created new record for orderId:", orderId, "shop:", shop);
      }

      // The checkout session token is checked at most once per request (reward and automations share it)
      const shopHost = String(shop).toLowerCase();
      let tokenShopPromise = null;
      const getTokenShop = () => (tokenShopPromise ??= verifiedCheckoutShop(request, token));

      // Survey finished: hand out the reward code. One per order, only from a verified checkout of this shop,
      // and only for this shop's real orders.
      let discountCode = record?.discountCode ?? null;
      if (complete && !discountCode && validAnswers.length > 0 && rewardIsLive(parseReward(survey.reward))) {
        const tokenShop = await getTokenShop();
        if (!tokenShop || (tokenShop.dest !== shopHost && tokenShop.iss !== shopHost)) {
          console.warn("[reward] no code: checkout session token missing or for another shop", { shop, hasToken: Boolean(token), tokenShop });
        } else if (!(await orderBelongsToShop(shop, orderId))) {
          console.warn("[reward] no code: order not found for shop", { shop, orderId });
        } else {
          discountCode = await createRewardCode({ shop, survey });
          // Save only if no other request stored a code for this response in the meantime
          if (discountCode) {
            const saved = await prisma.apiProxyData.updateMany({ where: { id: record.id, discountCode: null }, data: { discountCode } });
            if (saved.count === 0) {
              const current = await prisma.apiProxyData.findUnique({ where: { id: record.id }, select: { discountCode: true } });
              discountCode = current?.discountCode ?? discountCode;
            }
          }
        }
      }

      // Survey finished: send it to the shop's Klaviyo, if connected (in the background, after the reward is saved)
      if (complete && validAnswers.length > 0) queueKlaviyoSync({ shop, recordId: record.id });

      // Survey finished: answer tags and the Shopify Flow trigger, only for a verified checkout of this shop
      // (the order itself is checked again in the background)
      if (complete && validAnswers.length > 0 && token) {
        const tokenShop = await getTokenShop();
        if (tokenShop && (tokenShop.dest === shopHost || tokenShop.iss === shopHost)) {
          queueSurveyAutomations({ shop, recordId: record.id, orderId });
        }
      }

      return new Response(
        JSON.stringify({
          message: "Success",
          shop: shop,
          discountCode,
          receivedData: { 
            shop,
            shopDomain, 
            email, 
            surveyTitle, 
            orderId, 
            answers: validAnswers,
            surveyFound: true,
            questionsValidated: true
          }
        }),
        {
          status: 200,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          }
        }
      );

    } catch (error) {
      console.error("❌ Error:", error);
      return new Response(
        JSON.stringify({
          message: "Failed",
          shop: shop,
          error: error.message
        }),
        {
          status: 500,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          }
        }
      );
    }
  }

  // If no params, just return a simple response with shop info
  return new Response(
    JSON.stringify({
      message: "Proxy endpoint is working",
      method: "GET",
      shop: shop,
      multiTenant: true,
      hint: "Include query parameters: shop, email, surveyTitle, orderId, answers"
    }),
    {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      }
    }
  );
}

/**
 * Handle POST requests (alternative to GET with query params)
 * Multi-tenant version
 * 
 * Expected body:
 * {
 *   "shop": "mystore.myshopify.com",  // REQUIRED
 *   "shopDomain": "mystore.myshopify.com",
 *   "email": "customer@example.com",
 *   "surveyTitle": "Customer Survey",
 *   "orderId": "12345",
 *   "answers": [...]
 * }
 */
export async function action({ request }) {
  console.log("✅ POST request received in action");

  try {
    const data = await request.json();
    const { shop, shopDomain, surveyTitle, orderId, answers } = data;
    const email = String(data.email ?? "").trim() || "Guest"; // buyer email is not always available

    console.log("Survey response received (POST):", { shop, orderId, answers: Array.isArray(answers) ? answers.length : 0 });

    // Validate shop parameter (CRITICAL for multi-tenancy)
    if (!shop) {
      console.error("❌ Missing required 'shop' parameter");
      return new Response(
        JSON.stringify({
          message: "Failed",
          error: "Missing required 'shop' parameter for multi-tenancy",
          hint: "Include 'shop' in your request body"
        }),
        {
          status: 400,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          }
        }
      );
    }

    // Validate required fields
    if (!email || !surveyTitle || !orderId || !answers) {
      return new Response(
        JSON.stringify({
          message: "Failed",
          error: "Missing required fields: email, surveyTitle, orderId, or answers"
        }),
        {
          status: 400,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          }
        }
      );
    }

    // Filter out null/undefined values and invalid answers
    const validAnswers = answers.filter(answer => 
      answer !== null && 
      answer !== undefined && 
      answer.questionTitle && 
      answer.questionTitle.trim() !== ''
    );

    // Check if record already exists for THIS SHOP
    const existingRecord = await prisma.apiProxyData.findFirst({
      where: { 
        orderId: orderId,
        shop: shop, // Multi-tenant filter
      },
    });

    // Validate that survey exists in THIS SHOP's database
    const survey = await prisma.survey.findFirst({
      where: {
        title: surveyTitle,
        shop: shop, // Multi-tenant filter
      },
      include: {
        questions: true,
      },
    });

    if (!survey) {
      console.log(`⚠️ Survey "${surveyTitle}" not found for shop: ${shop}`);
      return new Response(
        JSON.stringify({
          message: "Failed",
          error: `Survey "${surveyTitle}" not found for this shop`,
          shop: shop
        }),
        {
          status: 404,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          }
        }
      );
    }

    // Update or create the record with shop association
    if (existingRecord) {
      await prisma.apiProxyData.update({
        where: { id: existingRecord.id },
        data: {
          email: email,
          surveyTitle: surveyTitle,
          answers: JSON.stringify(validAnswers),
          shopDomain: shopDomain || existingRecord.shopDomain,
        },
      });
      console.log("✅ Updated existing record for orderId:", orderId, "shop:", shop);
    } else {
      await prisma.apiProxyData.create({
        data: {
          shop: shop, // CRITICAL: Associate with shop for multi-tenancy
          shopDomain: shopDomain,
          email: email,
          surveyTitle: surveyTitle,
          orderId: orderId,
          answers: JSON.stringify(validAnswers),
        },
      });
      console.log("✅ Created new record for orderId:", orderId, "shop:", shop);
    }

    return new Response(
      JSON.stringify({
        message: "Success",
        shop: shop,
        receivedData: { 
          shop,
          shopDomain, 
          email, 
          surveyTitle, 
          orderId, 
          answers: validAnswers,
          surveyFound: true
        }
      }),
      {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        }
      }
    );

  } catch (error) {
    console.error("❌ Error in POST:", error);
    return new Response(
      JSON.stringify({
        message: "Failed",
        error: error.message
      }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        }
      }
    );
  }
}
