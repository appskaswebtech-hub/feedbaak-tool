-- MySQL. Automations (answer tags + Shopify Flow trigger) and "shuffle answer order".
-- Additive only: two NEW tables and one NEW column with a default. No existing row or column is changed.
-- Run once on the live DB (take a backup first) BEFORE deploying the server code that uses it:
-- the new code reads Question.shuffleOptions, so the column must exist first.
-- Safe to run twice: the tables use IF NOT EXISTS and the column is only added when missing.
-- Do NOT run `prisma migrate dev` or `db push` on live.

CREATE TABLE IF NOT EXISTS `ShopAutomation` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop` VARCHAR(191) NOT NULL,
    `tagOrders` BOOLEAN NOT NULL DEFAULT false,
    `tagCustomers` BOOLEAN NOT NULL DEFAULT false,
    `tagPrefix` VARCHAR(191) NOT NULL DEFAULT 'Survey',
    `flowEnabled` BOOLEAN NOT NULL DEFAULT false,
    `flowEventAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ShopAutomation_shop_key`(`shop`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `AutomationRun` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `shop` VARCHAR(191) NOT NULL,
    `recordId` INTEGER NOT NULL,
    `orderTagged` BOOLEAN NOT NULL DEFAULT false,
    `customerTagged` BOOLEAN NOT NULL DEFAULT false,
    `flowSent` BOOLEAN NOT NULL DEFAULT false,
    `tagCount` INTEGER NOT NULL DEFAULT 0,
    `error` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AutomationRun_recordId_key`(`recordId`),
    INDEX `AutomationRun_shop_createdAt_idx`(`shop`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Question.shuffleOptions, added only when the column is missing (MySQL / MariaDB have no
-- "ADD COLUMN IF NOT EXISTS" in every version, so check information_schema first).
SET @has_shuffle := (
    SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Question' AND COLUMN_NAME = 'shuffleOptions'
);
SET @sql := IF(@has_shuffle = 0,
    'ALTER TABLE `Question` ADD COLUMN `shuffleOptions` BOOLEAN NOT NULL DEFAULT false',
    'SELECT ''Question.shuffleOptions already exists''');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
