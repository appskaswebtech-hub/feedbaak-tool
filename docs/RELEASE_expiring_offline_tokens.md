# Release runbook: expiring offline access tokens

**Why:** From January 1, 2027, Shopify removes public apps that still use non-expiring offline access tokens from the App Store and blocks new installs. Installed stores keep working.
Docs: https://shopify.dev/docs/apps/build/authentication-authorization/migrate-to-expiring-offline-access-tokens

**What changes:**
- `@shopify/shopify-app-remix` ~4.1.1, `@shopify/shopify-api` ^12.3.0, `@shopify/shopify-app-session-storage-prisma` ^8.0.1, `prisma` / `@prisma/client` ~6.19.3
- `future.expiringOfflineAccessTokens: true` in `app/shopify.server.js`. The Admin API version stays `October24`, so no query changes.
- Two nullable `Session` columns: `refreshToken`, `refreshTokenExpires`
- `scripts/migrate-offline-tokens.mjs` exchanges the existing non-expiring tokens for expiring ones
- Node **>= 20.10** is required (Dockerfile now uses `node:20-alpine`)

**Behaviour:**
- New installs get a 1-hour token plus a 90-day refresh token. The library refreshes it automatically, 5 minutes before it expires.
- Existing stores keep their old token and keep working until the migration script runs.

## Order of steps on production (do not change the order)

0. **Check** the production Node version (`node -v`). It must be **20.10 or newer**. If it is older, upgrade Node first.
1. **Back up** the production database.
2. **Run** `prisma/manual_sql/2026_add_session_refresh_token_columns.sql` on the production DB.
   Check the table name first: `SHOW TABLES LIKE 'session';` (case matters on Linux).
   Verify the new columns: `SHOW COLUMNS FROM `Session` LIKE 'refreshToken%';`
3. **Deploy the server code**:
   1. `git pull`
   2. `npm ci`
   3. `npx prisma generate` (do NOT run `migrate` or `db push`)
   4. `npm run build`
   5. Restart the app process.
4. **Smoke test** on one real store:
   1. Open the app in the admin. Every page should load.
   2. Place a test order. The thank-you survey should show and submit.
   3. Check that the response appears in Manage Feedbacks.
   4. Check the server logs for errors.
5. **Migrate the existing tokens**. Run on the production server, from the app folder, with the production env vars loaded (`DATABASE_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`):
   1. `node scripts/migrate-offline-tokens.mjs`: dry run. It lists the stores and changes nothing.
   2. `node scripts/migrate-offline-tokens.mjs --apply --shop=<one-test-store>.myshopify.com`
   3. Repeat the smoke test on that store.
   4. `node scripts/migrate-offline-tokens.mjs --apply`: migrates all the remaining stores.
   5. Keep the summary output. Stores listed as "skipped" have usually uninstalled the app.
6. **Verify** in Partner/Dev Dashboard → app → Logs: filter Type "GraphQL request", Token type "Offline, non-expiring". New entries should stop appearing.

No `shopify app deploy` is needed. This change is server-side only (no extension or config change).

## Rollback

- **Before step 5:** redeploy the previous commit and restart. The two new columns are harmless to old code.
- **After step 5:** the old tokens are invalidated. Do **not** roll back to the 3.x code, because 3.x cannot refresh tokens and its Admin API calls would fail after one hour. Fix forward instead. If a single store ever breaks, the merchant opening the app creates a fresh token automatically.

## Do not

- Do not enable "Admin API token expiry" enforcement in the dashboard before step 5 is finished.
- Do not run `npm audit fix --force` or upgrade `@shopify/shopify-app-remix` to 4.2+. Version 4.2 needs `@shopify/shopify-api` 13, which `session-storage-prisma` 8 does not support.
