/**
 * One-off migration: exchange every stored NON-expiring offline access token for an
 * expiring offline token + refresh token (Shopify "Migrate all installations at once").
 *
 * Docs: https://shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens
 *
 * IMPORTANT
 * - Run only AFTER the new server code (expiringOfflineAccessTokens: true) is deployed and working,
 *   and after the Session columns from prisma/manual_sql/2026_add_session_refresh_token_columns.sql exist.
 * - A successful exchange permanently invalidates the old token. The new token is saved right away.
 *   If saving ever fails, the store recovers automatically the next time the merchant opens the app.
 * - Tokens are never printed.
 *
 * Usage (from the project root, with the app's env vars set):
 *   node scripts/migrate-offline-tokens.mjs                      -> dry run: list stores, change nothing
 *   node scripts/migrate-offline-tokens.mjs --apply --shop=x.myshopify.com   -> migrate one store
 *   node scripts/migrate-offline-tokens.mjs --apply              -> migrate all remaining stores
 *
 * Required env: DATABASE_URL, SHOPIFY_API_KEY, SHOPIFY_API_SECRET (read from .env if present).
 */
import "dotenv/config";
import "@shopify/shopify-api/adapters/node";
import { shopifyApi, ApiVersion } from "@shopify/shopify-api";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { PrismaClient } from "@prisma/client";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const ONLY_SHOP = (args.find((a) => a.startsWith("--shop=")) || "").slice("--shop=".length).trim().toLowerCase();
const DELAY_MS = 300; // stay well below Shopify rate limits

const { SHOPIFY_API_KEY, SHOPIFY_API_SECRET, SHOPIFY_APP_URL } = process.env;
if (!process.env.DATABASE_URL) fail("DATABASE_URL is not set.");
if (APPLY && (!SHOPIFY_API_KEY || !SHOPIFY_API_SECRET)) fail("SHOPIFY_API_KEY and SHOPIFY_API_SECRET must be set to use --apply.");

const prisma = new PrismaClient();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

async function main() {
  // Offline sessions that still hold a non-expiring token (no expiry, no refresh token)
  const rows = await prisma.session.findMany({
    where: {
      isOnline: false,
      expires: null,
      refreshToken: null,
      ...(ONLY_SHOP ? { shop: ONLY_SHOP } : {}),
    },
    select: { id: true, shop: true },
    orderBy: { shop: "asc" },
  });

  console.log(`${APPLY ? "APPLY" : "DRY RUN"}: ${rows.length} offline session(s) with a non-expiring token${ONLY_SHOP ? ` for ${ONLY_SHOP}` : ""}.`);
  rows.forEach((r, i) => console.log(`  ${i + 1}. ${r.shop}`));
  if (!APPLY || rows.length === 0) {
    if (!APPLY) console.log("Nothing changed. Re-run with --apply (optionally --shop=...) to migrate.");
    return;
  }

  const api = shopifyApi({
    apiKey: SHOPIFY_API_KEY,
    apiSecretKey: SHOPIFY_API_SECRET,
    apiVersion: ApiVersion.October24,
    hostName: (SHOPIFY_APP_URL || "https://localhost").replace(/^https?:\/\//, "").replace(/\/.*$/, ""),
    isEmbeddedApp: true,
    logger: { level: 0 }, // errors only; never logs tokens
  });
  const storage = new PrismaSessionStorage(prisma);

  const result = { migrated: [], skipped: [], saveFailed: [] };
  for (const { id, shop } of rows) {
    // Re-read the full row right before exchanging (the app may have refreshed it meanwhile)
    const current = await storage.loadSession(id);
    if (!current?.accessToken || current.expires || current.refreshToken) {
      result.skipped.push(`${shop} (already migrated)`);
      continue;
    }

    let newSession;
    try {
      ({ session: newSession } = await api.auth.migrateToExpiringToken({
        shop,
        nonExpiringOfflineAccessToken: current.accessToken,
      }));
    } catch (error) {
      // Typical: the store uninstalled the app and the token is no longer valid. Nothing to migrate.
      const status = error?.response?.code ?? "?";
      result.skipped.push(`${shop} (exchange failed, HTTP ${status}: ${error?.message ?? "unknown error"})`);
      await sleep(DELAY_MS);
      continue;
    }

    // The library builds the same row id (offline_<shop>), so the existing row is updated in place
    if (newSession.id !== id) {
      console.error(`  ID MISMATCH for ${shop}: stored "${id}", new "${newSession.id}". Saving under the stored id.`);
    }
    newSession.id = id;
    let saved = false;
    for (let attempt = 1; attempt <= 3 && !saved; attempt++) {
      try {
        saved = await storage.storeSession(newSession);
      } catch (error) {
        console.error(`  save attempt ${attempt} failed for ${shop}: ${error.message}`);
        await sleep(1000 * attempt);
      }
    }
    if (saved) {
      result.migrated.push(shop);
      console.log(`  migrated: ${shop} (token expires ${newSession.expires?.toISOString()})`);
    } else {
      result.saveFailed.push(shop);
      console.error(`  NOT SAVED: ${shop}. It recovers when the merchant next opens the app.`);
    }
    await sleep(DELAY_MS);
  }

  console.log("\nSummary");
  console.log(`  migrated:    ${result.migrated.length}`);
  console.log(`  skipped:     ${result.skipped.length}`);
  result.skipped.forEach((s) => console.log(`    - ${s}`));
  console.log(`  save failed: ${result.saveFailed.length}`);
  result.saveFailed.forEach((s) => console.log(`    - ${s}`));
}

main()
  .catch((error) => {
    console.error("Migration stopped:", error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
