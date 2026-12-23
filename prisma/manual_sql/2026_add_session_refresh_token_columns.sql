-- MySQL. Adds the columns needed for Shopify expiring offline access tokens
-- (@shopify/shopify-app-session-storage-prisma 8.x stores the refresh token and its expiry).
-- Additive only: both columns are nullable, so existing sessions (non-expiring tokens) are untouched
-- and every installed store keeps working exactly as before.
-- Run once on the live DB (take a backup first) BEFORE deploying the new server code.
-- The new server code fails to save sessions if these columns are missing.
-- Do NOT run `prisma migrate dev` or `db push` on live.
--
-- Table name: Prisma model `Session` -> table `Session`. On a case-sensitive server (Linux),
-- confirm the real name first with: SHOW TABLES LIKE 'session';

ALTER TABLE `Session`
  ADD COLUMN `refreshToken`        TEXT        NULL,
  ADD COLUMN `refreshTokenExpires` DATETIME(3) NULL;

-- Check (should list both new columns):
-- SHOW COLUMNS FROM `Session` LIKE 'refreshToken%';
