-- MySQL. Adds columns required by the survey reward (discount code) feature.
-- Additive only: both columns are nullable, so existing live rows are untouched
-- and existing surveys behave exactly as before (no reward).
-- Run once on the live DB (take a backup first) BEFORE deploying the new server code.
-- Do NOT run `prisma migrate dev` or `db push` on live.

ALTER TABLE `Survey`
  ADD COLUMN `reward` TEXT NULL;

ALTER TABLE `ApiProxyData`
  ADD COLUMN `discountCode` VARCHAR(191) NULL;
