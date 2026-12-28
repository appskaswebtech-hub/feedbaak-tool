-- MySQL. Adds the table for the Klaviyo integration (one row per shop that connects Klaviyo).
-- Additive only: a NEW table; no existing table, column or row is changed.
-- Generated with `prisma migrate diff` against a DB that already matches the previous schema.
-- Run once on the live DB (take a backup first) BEFORE deploying the server code that uses it.
-- Safe to run twice (IF NOT EXISTS). Do NOT run `prisma migrate dev` or `db push` on live.

CREATE TABLE IF NOT EXISTS `ShopIntegration` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop` VARCHAR(191) NOT NULL,
    `klaviyoApiKey` TEXT NULL,
    `klaviyoKeyHint` VARCHAR(191) NULL,
    `klaviyoAccount` VARCHAR(191) NULL,
    `klaviyoEnabled` BOOLEAN NOT NULL DEFAULT false,
    `klaviyoSentCount` INTEGER NOT NULL DEFAULT 0,
    `klaviyoLastSyncAt` DATETIME(3) NULL,
    `klaviyoLastError` TEXT NULL,
    `klaviyoLastErrorAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ShopIntegration_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
