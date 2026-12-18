/*
  Warnings:

  - Added the required column `workspaceId` to the `scheduled_job` table without a default value. This is not possible if the table is not empty.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_scheduled_job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cronExpr" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "catchUp" TEXT NOT NULL DEFAULT 'latest',
    "lastRunAt" DATETIME,
    "nextRunAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_scheduled_job" ("catchUp", "createdAt", "cronExpr", "enabled", "id", "jobType", "lastRunAt", "name", "nextRunAt", "payloadJson", "timezone", "updatedAt") SELECT "catchUp", "createdAt", "cronExpr", "enabled", "id", "jobType", "lastRunAt", "name", "nextRunAt", "payloadJson", "timezone", "updatedAt" FROM "scheduled_job";
DROP TABLE "scheduled_job";
ALTER TABLE "new_scheduled_job" RENAME TO "scheduled_job";
CREATE UNIQUE INDEX "scheduled_job_name_key" ON "scheduled_job"("name");
CREATE INDEX "scheduled_job_enabled_nextRunAt_idx" ON "scheduled_job"("enabled", "nextRunAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
