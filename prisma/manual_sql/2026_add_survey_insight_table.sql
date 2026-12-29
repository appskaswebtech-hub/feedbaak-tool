-- MySQL. Adds the table for AI insight reports (one row per report a merchant creates).
-- Additive only: a NEW table; no existing table, column or row is changed.
-- Generated with `prisma migrate diff` against a DB that already matches the previous schema.
-- Run once on the live DB (take a backup first) BEFORE deploying the server code that uses it.
-- Safe to run twice (IF NOT EXISTS). Do NOT run `prisma migrate dev` or `db push` on live.

CREATE TABLE IF NOT EXISTS `SurveyInsight` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop` VARCHAR(191) NOT NULL,
    `surveyTitle` VARCHAR(191) NULL,
    `period` VARCHAR(191) NOT NULL,
    `responseCount` INTEGER NOT NULL DEFAULT 0,
    `textCount` INTEGER NOT NULL DEFAULT 0,
    `result` LONGTEXT NOT NULL,
    `model` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SurveyInsight_shop_createdAt_idx`(`shop`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
