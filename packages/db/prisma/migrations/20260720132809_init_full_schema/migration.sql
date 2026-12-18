-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "passphraseHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "workspace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "setting" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "valueJson" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "secret" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "ciphertext" BLOB NOT NULL,
    "iv" BLOB NOT NULL,
    "authTag" BLOB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "secret_grant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "enginePubKey" TEXT NOT NULL,
    "sealedKek" BLOB NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "engine_heartbeat" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "pid" INTEGER NOT NULL,
    "bootedAt" DATETIME NOT NULL,
    "beatAt" DATETIME NOT NULL,
    "ephemeralPubKey" TEXT NOT NULL,
    "version" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "app_meta" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "valueJson" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "node" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "importance" INTEGER NOT NULL DEFAULT 0,
    "lastTouchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "edge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "weight" REAL NOT NULL DEFAULT 0.5,
    "origin" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'confirmed',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "edge_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "edge_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "descriptionMd" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "collection_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "collection_item" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "collectionId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collection_item_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "collection" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "collection_item_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "note" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "note_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "event_store" (
    "seq" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "payloadJson" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorType" TEXT NOT NULL,
    "correlationId" TEXT,
    "causationId" TEXT,
    "dispatchedAt" DATETIME
);

-- CreateTable
CREATE TABLE "goal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "horizon" TEXT NOT NULL,
    "successCriteriaMd" TEXT,
    "targetDate" DATETIME,
    "achievedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "goal_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "project" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "goalId" TEXT,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "targetDate" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "project_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "project_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "goal" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "milestone" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "dueAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "milestone_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "milestone_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT,
    "milestoneId" TEXT,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "dueAt" DATETIME,
    "estimateMinutes" INTEGER,
    "actualMinutes" INTEGER,
    "priorityScore" REAL NOT NULL DEFAULT 0,
    "recurringTaskId" TEXT,
    "blockedAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "task_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "task_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "project" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "task_dependency" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "dependsOnId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "task_dependency_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "task" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "task_dependency_dependsOnId_fkey" FOREIGN KEY ("dependsOnId") REFERENCES "task" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "recurring_task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "projectId" TEXT,
    "scheduleJson" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "nextAt" DATETIME NOT NULL,
    "lastGeneratedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "time_block" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "kind" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "startAt" DATETIME NOT NULL,
    "endAt" DATETIME NOT NULL,
    "focusQuality" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "cognitive_state_snapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "capturedAt" DATETIME NOT NULL,
    "mentalEnergy" REAL NOT NULL,
    "focusCapacity" REAL NOT NULL,
    "decisionFatigue" REAL NOT NULL,
    "burnoutRisk" REAL NOT NULL,
    "deepWorkReadiness" REAL NOT NULL,
    "confidence" REAL NOT NULL,
    "algoVersion" TEXT NOT NULL,
    "inputsJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "signal_sample" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" REAL NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "sourceEventSeq" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "business_profile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "monthlyFixedCostMinor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "metric_series" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "aggregation" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "metric_point" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seriesId" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "value" REAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "metric_point_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "metric_series" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "client" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "companyId" TEXT,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME,
    "mrrMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "lastTouchAt" DATETIME,
    "healthScore" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "client_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "deal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "offerId" TEXT,
    "stage" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "valueMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "probability" REAL,
    "source" TEXT,
    "nextActionAt" DATETIME,
    "closedAt" DATETIME,
    "lostReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "deal_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "deal_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "interaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "dealId" TEXT,
    "kind" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "summaryMd" TEXT,
    "nodeId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "interaction_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "client" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "offer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "priceMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "descriptionMd" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "offer_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "dealId" TEXT,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "issuedAt" DATETIME,
    "dueAt" DATETIME,
    "paidAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "invoice_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "entry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "clientId" TEXT,
    "offerId" TEXT,
    "invoiceId" TEXT,
    "category" TEXT,
    "vendor" TEXT,
    "recurring" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL,
    "importBatch" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "concept" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "definitionMd" TEXT,
    "domain" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "concept_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "concept_mastery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "stability" REAL NOT NULL DEFAULT 1,
    "retentionStrength" REAL NOT NULL DEFAULT 0,
    "lastReviewedAt" DATETIME,
    "reviewCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "concept_mastery_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "concept" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "flashcard" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "conceptId" TEXT,
    "front" TEXT NOT NULL,
    "back" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "stability" REAL NOT NULL DEFAULT 1,
    "difficulty" REAL NOT NULL DEFAULT 0.3,
    "intervalDays" REAL NOT NULL DEFAULT 0,
    "dueAt" DATETIME,
    "reps" INTEGER NOT NULL DEFAULT 0,
    "lapses" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "flashcard_conceptId_fkey" FOREIGN KEY ("conceptId") REFERENCES "concept" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "review_log" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "flashcardId" TEXT NOT NULL,
    "reviewedAt" DATETIME NOT NULL,
    "grade" INTEGER NOT NULL,
    "answerMs" INTEGER,
    "intervalBeforeDays" REAL NOT NULL,
    "intervalAfterDays" REAL NOT NULL,
    "stabilityBefore" REAL NOT NULL,
    "stabilityAfter" REAL NOT NULL,
    "difficultyBefore" REAL NOT NULL,
    "difficultyAfter" REAL NOT NULL,
    CONSTRAINT "review_log_flashcardId_fkey" FOREIGN KEY ("flashcardId") REFERENCES "flashcard" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "learning_path" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "targetSkill" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "learning_path_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "learning_path_step" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "pathId" TEXT NOT NULL,
    "conceptId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "learning_path_step_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "learning_path" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "health_metric" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "goodDirection" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "health_sample" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "metricId" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "value" REAL NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "health_sample_metricId_fkey" FOREIGN KEY ("metricId") REFERENCES "health_metric" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "habit_def" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 0,
    "targetPerWeek" INTEGER NOT NULL DEFAULT 7,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "habit_def_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "habit_log" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "habitId" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "done" BOOLEAN NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "habit_log_habitId_fkey" FOREIGN KEY ("habitId") REFERENCES "habit_def" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "mood_log" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "date" DATETIME NOT NULL,
    "mood" INTEGER NOT NULL,
    "energy" INTEGER NOT NULL,
    "stress" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "decision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "contextMd" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "decidedAt" DATETIME,
    "reviewByAt" DATETIME,
    "chosenOptionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "decision_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "decision_option" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "decisionId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "scenariosJson" TEXT NOT NULL,
    "expectedValueMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "timeCostHours" REAL NOT NULL DEFAULT 0,
    "riskScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "decision_option_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "decision" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "decision_outcome" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "decisionId" TEXT NOT NULL,
    "recordedAt" DATETIME NOT NULL,
    "verdict" TEXT NOT NULL,
    "actualImpactJson" TEXT,
    "lessonsMd" TEXT,
    "brier" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "decision_outcome_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "decision" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "semantic_memory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "halfLifeDays" REAL NOT NULL DEFAULT 90,
    "lastReinforcedAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "supersededById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "semantic_memory_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "memory_provenance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "memoryId" TEXT NOT NULL,
    "eventSeq" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "memory_provenance_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "semantic_memory" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "procedural_pattern" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "paramsJson" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "observationCount" INTEGER NOT NULL DEFAULT 1,
    "firstObservedAt" DATETIME NOT NULL,
    "lastObservedAt" DATETIME NOT NULL,
    "algoVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "episode_summary" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "grain" TEXT NOT NULL,
    "periodStart" DATETIME NOT NULL,
    "periodEnd" DATETIME NOT NULL,
    "summaryMd" TEXT NOT NULL,
    "eventCount" INTEGER NOT NULL,
    "modelCallId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "runAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "timeoutMs" INTEGER NOT NULL DEFAULT 120000,
    "heartbeatAt" DATETIME,
    "idempotencyKey" TEXT,
    "correlationId" TEXT,
    "claimedBy" TEXT,
    "claimedAt" DATETIME,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "lastError" TEXT,
    "resultJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "job_run" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "jobId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "workerId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "errorJson" TEXT,
    "startedAt" DATETIME NOT NULL,
    "finishedAt" DATETIME,
    "durationMs" INTEGER,
    CONSTRAINT "job_run_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "job" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "scheduled_job" (
    "id" TEXT NOT NULL PRIMARY KEY,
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

-- CreateTable
CREATE TABLE "agent_run" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "agentKind" TEXT NOT NULL,
    "graphName" TEXT NOT NULL,
    "graphVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "goalMd" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "triggerRef" TEXT,
    "parentRunId" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "correlationId" TEXT,
    "budgetJson" TEXT NOT NULL,
    "spentJson" TEXT NOT NULL DEFAULT '{}',
    "resumeCount" INTEGER NOT NULL DEFAULT 0,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "errorJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "agent_run_parentRunId_fkey" FOREIGN KEY ("parentRunId") REFERENCES "agent_run" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "agent_checkpoint" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "stateJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_checkpoint_runId_fkey" FOREIGN KEY ("runId") REFERENCES "agent_run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "agent_step" (
    "seq" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "runId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "nodeKind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "inputJson" TEXT,
    "outputJson" TEXT,
    "modelCallId" TEXT,
    "childRunId" TEXT,
    "errorJson" TEXT,
    "startedAt" DATETIME NOT NULL,
    "finishedAt" DATETIME,
    "durationMs" INTEGER,
    CONSTRAINT "agent_step_runId_fkey" FOREIGN KEY ("runId") REFERENCES "agent_run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "approval_request" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "toolName" TEXT NOT NULL,
    "argsJson" TEXT NOT NULL,
    "summaryMd" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "editedArgsJson" TEXT,
    "decidedAt" DATETIME,
    "decidedBy" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "approval_request_runId_fkey" FOREIGN KEY ("runId") REFERENCES "agent_run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "effect_journal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "stepIndex" INTEGER NOT NULL,
    "toolName" TEXT NOT NULL,
    "argsHash" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "resultJson" TEXT,
    "committedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "effect_journal_runId_fkey" FOREIGN KEY ("runId") REFERENCES "agent_run" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "model_call" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptKey" TEXT,
    "promptVersion" INTEGER,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "estMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "costMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "cacheHit" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL,
    "errorKind" TEXT,
    "correlationId" TEXT,
    "agentRunId" TEXT,
    "jobId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "model_budget" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "spentMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "capMicroUsd" INTEGER NOT NULL,
    "reservedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "model_response_cache" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "promptKey" TEXT NOT NULL,
    "promptVersion" INTEGER NOT NULL,
    "responseJson" TEXT NOT NULL,
    "tokensSaved" INTEGER NOT NULL DEFAULT 0,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastHitAt" DATETIME
);

-- CreateTable
CREATE TABLE "model_call_payload" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "modelCallId" TEXT NOT NULL,
    "requestJson" TEXT NOT NULL,
    "responseJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "model_call_payload_modelCallId_fkey" FOREIGN KEY ("modelCallId") REFERENCES "model_call" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "prompt_version" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "insight" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "suggestedActionsJson" TEXT NOT NULL,
    "forecastJson" TEXT,
    "modelCallId" TEXT,
    "computedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "insight_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "insight_score" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "insightId" TEXT,
    "kind" TEXT NOT NULL,
    "floorValue" REAL NOT NULL,
    "refinedValue" REAL,
    "delta" REAL,
    "rationale" TEXT,
    "algorithm" TEXT NOT NULL,
    "inputSnapshot" TEXT NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "modelCallId" TEXT,
    "computedAt" DATETIME NOT NULL,
    CONSTRAINT "insight_score_insightId_fkey" FOREIGN KEY ("insightId") REFERENCES "insight" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "score_history" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "scoreKind" TEXT NOT NULL,
    "value" REAL NOT NULL,
    "algorithm" TEXT NOT NULL,
    "inputSnapshot" TEXT NOT NULL,
    "modelCallId" TEXT,
    "computedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "briefing" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "forDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL,
    "sectionsJson" TEXT NOT NULL,
    "narrativeMd" TEXT,
    "modelCallId" TEXT,
    "generatedAt" DATETIME,
    "openedAt" DATETIME,
    "feedback" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "recommendation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "bodyMd" TEXT,
    "nodeId" TEXT,
    "briefingId" TEXT,
    "evidenceJson" TEXT NOT NULL,
    "score" REAL NOT NULL,
    "status" TEXT NOT NULL,
    "surfacedAt" DATETIME,
    "respondedAt" DATETIME,
    "actedAt" DATETIME,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "notification" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "workspaceId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME,
    "readAt" DATETIME
);

-- CreateTable
CREATE TABLE "audit_entry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "actorType" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "subject" TEXT,
    "detailJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "conversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "title" TEXT,
    "contextNodeId" TEXT,
    "lastMessageAt" DATETIME,
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "conversation_id_fkey" FOREIGN KEY ("id") REFERENCES "node" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "message" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "conversationId" TEXT NOT NULL,
    "streamSeq" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL DEFAULT '',
    "partialContent" TEXT,
    "partial" BOOLEAN NOT NULL DEFAULT false,
    "modelCallId" TEXT,
    "citationsJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "message_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "session_tokenHash_key" ON "session"("tokenHash");

-- CreateIndex
CREATE INDEX "session_expiresAt_idx" ON "session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "setting_workspaceId_key_key" ON "setting"("workspaceId", "key");

-- CreateIndex
CREATE INDEX "secret_grant_expiresAt_idx" ON "secret_grant"("expiresAt");

-- CreateIndex
CREATE INDEX "node_workspaceId_type_deletedAt_idx" ON "node"("workspaceId", "type", "deletedAt");

-- CreateIndex
CREATE INDEX "node_workspaceId_deletedAt_lastTouchedAt_idx" ON "node"("workspaceId", "deletedAt", "lastTouchedAt");

-- CreateIndex
CREATE INDEX "edge_sourceId_idx" ON "edge"("sourceId");

-- CreateIndex
CREATE INDEX "edge_targetId_idx" ON "edge"("targetId");

-- CreateIndex
CREATE INDEX "edge_workspaceId_status_kind_idx" ON "edge"("workspaceId", "status", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "edge_sourceId_targetId_kind_key" ON "edge"("sourceId", "targetId", "kind");

-- CreateIndex
CREATE INDEX "collection_item_collectionId_position_idx" ON "collection_item"("collectionId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "collection_item_collectionId_nodeId_key" ON "collection_item"("collectionId", "nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "event_store_id_key" ON "event_store"("id");

-- CreateIndex
CREATE INDEX "event_store_workspaceId_type_occurredAt_idx" ON "event_store"("workspaceId", "type", "occurredAt");

-- CreateIndex
CREATE INDEX "goal_workspaceId_status_idx" ON "goal"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "project_workspaceId_status_idx" ON "project"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "project_goalId_idx" ON "project"("goalId");

-- CreateIndex
CREATE INDEX "milestone_projectId_dueAt_idx" ON "milestone"("projectId", "dueAt");

-- CreateIndex
CREATE INDEX "task_workspaceId_status_priorityScore_idx" ON "task"("workspaceId", "status", "priorityScore");

-- CreateIndex
CREATE INDEX "task_workspaceId_dueAt_idx" ON "task"("workspaceId", "dueAt");

-- CreateIndex
CREATE INDEX "task_projectId_status_idx" ON "task"("projectId", "status");

-- CreateIndex
CREATE INDEX "task_dependency_dependsOnId_idx" ON "task_dependency"("dependsOnId");

-- CreateIndex
CREATE UNIQUE INDEX "task_dependency_taskId_dependsOnId_key" ON "task_dependency"("taskId", "dependsOnId");

-- CreateIndex
CREATE INDEX "recurring_task_workspaceId_active_nextAt_idx" ON "recurring_task"("workspaceId", "active", "nextAt");

-- CreateIndex
CREATE INDEX "time_block_workspaceId_startAt_idx" ON "time_block"("workspaceId", "startAt");

-- CreateIndex
CREATE INDEX "time_block_taskId_idx" ON "time_block"("taskId");

-- CreateIndex
CREATE INDEX "cognitive_state_snapshot_workspaceId_capturedAt_idx" ON "cognitive_state_snapshot"("workspaceId", "capturedAt");

-- CreateIndex
CREATE INDEX "signal_sample_workspaceId_kind_occurredAt_idx" ON "signal_sample"("workspaceId", "kind", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "business_profile_workspaceId_key" ON "business_profile"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "metric_series_workspaceId_key_key" ON "metric_series"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "metric_point_seriesId_date_key" ON "metric_point"("seriesId", "date");

-- CreateIndex
CREATE INDEX "client_workspaceId_status_lastTouchAt_idx" ON "client"("workspaceId", "status", "lastTouchAt");

-- CreateIndex
CREATE INDEX "deal_workspaceId_stage_nextActionAt_idx" ON "deal"("workspaceId", "stage", "nextActionAt");

-- CreateIndex
CREATE INDEX "deal_clientId_idx" ON "deal"("clientId");

-- CreateIndex
CREATE INDEX "interaction_clientId_occurredAt_idx" ON "interaction"("clientId", "occurredAt");

-- CreateIndex
CREATE INDEX "invoice_workspaceId_status_dueAt_idx" ON "invoice"("workspaceId", "status", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_workspaceId_number_key" ON "invoice"("workspaceId", "number");

-- CreateIndex
CREATE INDEX "entry_workspaceId_occurredAt_idx" ON "entry"("workspaceId", "occurredAt");

-- CreateIndex
CREATE INDEX "entry_workspaceId_kind_occurredAt_idx" ON "entry"("workspaceId", "kind", "occurredAt");

-- CreateIndex
CREATE INDEX "entry_clientId_occurredAt_idx" ON "entry"("clientId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "concept_mastery_conceptId_key" ON "concept_mastery"("conceptId");

-- CreateIndex
CREATE INDEX "concept_mastery_workspaceId_retentionStrength_idx" ON "concept_mastery"("workspaceId", "retentionStrength");

-- CreateIndex
CREATE INDEX "flashcard_workspaceId_status_dueAt_idx" ON "flashcard"("workspaceId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "review_log_flashcardId_reviewedAt_idx" ON "review_log"("flashcardId", "reviewedAt");

-- CreateIndex
CREATE INDEX "review_log_workspaceId_reviewedAt_idx" ON "review_log"("workspaceId", "reviewedAt");

-- CreateIndex
CREATE UNIQUE INDEX "learning_path_step_pathId_position_key" ON "learning_path_step"("pathId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "health_metric_workspaceId_key_key" ON "health_metric"("workspaceId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "health_sample_metricId_date_key" ON "health_sample"("metricId", "date");

-- CreateIndex
CREATE INDEX "habit_def_workspaceId_status_idx" ON "habit_def"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "habit_log_habitId_date_key" ON "habit_log"("habitId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "mood_log_workspaceId_date_key" ON "mood_log"("workspaceId", "date");

-- CreateIndex
CREATE INDEX "decision_workspaceId_status_reviewByAt_idx" ON "decision"("workspaceId", "status", "reviewByAt");

-- CreateIndex
CREATE INDEX "decision_option_decisionId_idx" ON "decision_option"("decisionId");

-- CreateIndex
CREATE UNIQUE INDEX "decision_outcome_decisionId_key" ON "decision_outcome"("decisionId");

-- CreateIndex
CREATE INDEX "semantic_memory_workspaceId_status_confidence_idx" ON "semantic_memory"("workspaceId", "status", "confidence");

-- CreateIndex
CREATE INDEX "memory_provenance_eventSeq_idx" ON "memory_provenance"("eventSeq");

-- CreateIndex
CREATE UNIQUE INDEX "memory_provenance_memoryId_eventSeq_key" ON "memory_provenance"("memoryId", "eventSeq");

-- CreateIndex
CREATE INDEX "procedural_pattern_workspaceId_kind_status_idx" ON "procedural_pattern"("workspaceId", "kind", "status");

-- CreateIndex
CREATE UNIQUE INDEX "episode_summary_workspaceId_grain_periodStart_key" ON "episode_summary"("workspaceId", "grain", "periodStart");

-- CreateIndex
CREATE INDEX "job_status_runAt_priority_idx" ON "job"("status", "runAt", "priority");

-- CreateIndex
CREATE INDEX "job_status_heartbeatAt_idx" ON "job"("status", "heartbeatAt");

-- CreateIndex
CREATE INDEX "job_correlationId_idx" ON "job"("correlationId");

-- CreateIndex
CREATE UNIQUE INDEX "job_type_idempotencyKey_key" ON "job"("type", "idempotencyKey");

-- CreateIndex
CREATE INDEX "job_run_jobId_id_idx" ON "job_run"("jobId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "job_run_jobId_attempt_key" ON "job_run"("jobId", "attempt");

-- CreateIndex
CREATE UNIQUE INDEX "scheduled_job_name_key" ON "scheduled_job"("name");

-- CreateIndex
CREATE INDEX "scheduled_job_enabled_nextRunAt_idx" ON "scheduled_job"("enabled", "nextRunAt");

-- CreateIndex
CREATE INDEX "agent_run_workspaceId_status_idx" ON "agent_run"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "agent_run_workspaceId_agentKind_startedAt_idx" ON "agent_run"("workspaceId", "agentKind", "startedAt");

-- CreateIndex
CREATE INDEX "agent_run_parentRunId_idx" ON "agent_run"("parentRunId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_checkpoint_runId_stepIndex_key" ON "agent_checkpoint"("runId", "stepIndex");

-- CreateIndex
CREATE INDEX "agent_step_runId_seq_idx" ON "agent_step"("runId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "agent_step_runId_stepIndex_key" ON "agent_step"("runId", "stepIndex");

-- CreateIndex
CREATE INDEX "approval_request_workspaceId_status_createdAt_idx" ON "approval_request"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "approval_request_runId_stepIndex_key" ON "approval_request"("runId", "stepIndex");

-- CreateIndex
CREATE UNIQUE INDEX "effect_journal_runId_stepIndex_key" ON "effect_journal"("runId", "stepIndex");

-- CreateIndex
CREATE INDEX "model_call_day_feature_idx" ON "model_call"("day", "feature");

-- CreateIndex
CREATE INDEX "model_call_workspaceId_createdAt_idx" ON "model_call"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "model_call_status_createdAt_idx" ON "model_call"("status", "createdAt");

-- CreateIndex
CREATE INDEX "model_call_correlationId_idx" ON "model_call"("correlationId");

-- CreateIndex
CREATE UNIQUE INDEX "model_budget_workspaceId_day_feature_key" ON "model_budget"("workspaceId", "day", "feature");

-- CreateIndex
CREATE INDEX "model_response_cache_expiresAt_idx" ON "model_response_cache"("expiresAt");

-- CreateIndex
CREATE INDEX "model_response_cache_workspaceId_promptKey_idx" ON "model_response_cache"("workspaceId", "promptKey");

-- CreateIndex
CREATE UNIQUE INDEX "model_call_payload_modelCallId_key" ON "model_call_payload"("modelCallId");

-- CreateIndex
CREATE UNIQUE INDEX "prompt_version_key_version_key" ON "prompt_version"("key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "insight_nodeId_key" ON "insight"("nodeId");

-- CreateIndex
CREATE INDEX "insight_score_workspaceId_kind_refinedValue_idx" ON "insight_score"("workspaceId", "kind", "refinedValue");

-- CreateIndex
CREATE INDEX "insight_score_workspaceId_kind_computedAt_idx" ON "insight_score"("workspaceId", "kind", "computedAt");

-- CreateIndex
CREATE UNIQUE INDEX "insight_score_entityId_kind_key" ON "insight_score"("entityId", "kind");

-- CreateIndex
CREATE INDEX "score_history_entityId_scoreKind_computedAt_idx" ON "score_history"("entityId", "scoreKind", "computedAt");

-- CreateIndex
CREATE UNIQUE INDEX "briefing_workspaceId_kind_forDate_key" ON "briefing"("workspaceId", "kind", "forDate");

-- CreateIndex
CREATE INDEX "recommendation_workspaceId_status_surfacedAt_idx" ON "recommendation"("workspaceId", "status", "surfacedAt");

-- CreateIndex
CREATE INDEX "recommendation_nodeId_idx" ON "recommendation"("nodeId");

-- CreateIndex
CREATE INDEX "notification_channel_id_idx" ON "notification"("channel", "id");

-- CreateIndex
CREATE INDEX "notification_workspaceId_createdAt_idx" ON "notification"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "audit_entry_workspaceId_createdAt_idx" ON "audit_entry"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "conversation_workspaceId_lastMessageAt_idx" ON "conversation"("workspaceId", "lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "message_conversationId_streamSeq_key" ON "message"("conversationId", "streamSeq");

-- @nexus:raw begin ---------------------------------------------------------------

-- Chunks: the FTS unit. Doubles as the FTS5 external-content table, so it carries an
-- integer rowid (which FTS5 requires and our cuid2 PKs cannot provide) alongside the
-- cuid2 id that citations and embeddings reference.
CREATE TABLE IF NOT EXISTS chunk (
  rowid       INTEGER PRIMARY KEY,
  id          TEXT    NOT NULL UNIQUE,
  nodeId      TEXT    NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  text        TEXT    NOT NULL,
  tokenCount  INTEGER NOT NULL DEFAULT 0,
  contentHash TEXT    NOT NULL,
  UNIQUE (nodeId, seq)
);
CREATE INDEX IF NOT EXISTS chunk_node ON chunk(nodeId);

CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  text,
  content='chunk', content_rowid='rowid',
  tokenize='porter unicode61'
);

-- Canonical FTS5 external-content sync. Routing every write through triggers means the
-- index cannot drift from its source; an application-level sync eventually would.
CREATE TRIGGER IF NOT EXISTS chunk_ai AFTER INSERT ON chunk BEGIN
  INSERT INTO chunk_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS chunk_ad AFTER DELETE ON chunk BEGIN
  INSERT INTO chunk_fts(chunk_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER IF NOT EXISTS chunk_au AFTER UPDATE ON chunk BEGIN
  INSERT INTO chunk_fts(chunk_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO chunk_fts(rowid, text) VALUES (new.rowid, new.text);
END;

-- Embeddings, keyed on chunk.id to match the C8 grain. Vectors are L2-normalised on
-- write, so cosine similarity is a plain dot product on read.
CREATE TABLE IF NOT EXISTS chunk_embedding (
  chunkId   TEXT    NOT NULL REFERENCES chunk(id) ON DELETE CASCADE,
  model     TEXT    NOT NULL,
  dims      INTEGER NOT NULL,
  vec       BLOB    NOT NULL,
  textHash  TEXT    NOT NULL,
  createdAt TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (chunkId, model)
) WITHOUT ROWID;

-- Query expansion: a user who writes "Q3 plan" once and "third-quarter plan" thereafter
-- would otherwise get two disconnected islands in their own graph.
CREATE TABLE IF NOT EXISTS node_alias (
  nodeId TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  alias  TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (nodeId, alias)
) WITHOUT ROWID;

-- Spreading-activation weights as data (CONTRACTS C3), so tuning them is a migration
-- rather than a code change.
CREATE TABLE IF NOT EXISTS edge_kind_weight (
  kind   TEXT PRIMARY KEY,
  factor REAL NOT NULL
);
INSERT OR REPLACE INTO edge_kind_weight (kind, factor) VALUES
  ('part_of', 0.90), ('blocks', 0.90), ('derived_from', 0.80), ('references', 0.75),
  ('about', 0.70), ('supports', 0.60), ('contradicts', 0.60), ('mentions', 0.55),
  ('similar_to', 0.40);

-- Inverse edges are never stored — traversal reads this view instead. Storing both
-- directions doubles writes and guarantees eventual disagreement between them.
CREATE VIEW IF NOT EXISTS edge_bidir AS
  SELECT sourceId, targetId, kind, weight, status, workspaceId FROM edge
  UNION ALL
  SELECT targetId AS sourceId, sourceId AS targetId, kind, weight, status, workspaceId FROM edge;

-- Enum defence in depth (doc 03 §1.5/§4.4). The TypeScript union is the source of truth;
-- these make an invalid value impossible even from a raw statement or a bad migration.
CREATE TRIGGER IF NOT EXISTS node_type_check BEFORE INSERT ON node
WHEN new.type NOT IN (
  'note','document','book','article','idea','person','company','meeting_note','goal',
  'project','milestone','task','concept','client','deal','offer','invoice','decision',
  'semantic_memory','habit','learning_path','collection','conversation'
)
BEGIN SELECT RAISE(ABORT, 'invalid node.type'); END;

CREATE TRIGGER IF NOT EXISTS edge_kind_check BEFORE INSERT ON edge
WHEN new.kind NOT IN (
  'part_of','blocks','derived_from','references','about','mentions','supports',
  'contradicts','similar_to'
)
BEGIN SELECT RAISE(ABORT, 'invalid edge.kind'); END;

CREATE TRIGGER IF NOT EXISTS edge_status_check BEFORE INSERT ON edge
WHEN new.status NOT IN ('proposed','confirmed','rejected')
BEGIN SELECT RAISE(ABORT, 'invalid edge.status'); END;

-- An edge from a node to itself is always a bug, and a self-loop makes the
-- spreading-activation CTE re-enter the same node every hop.
CREATE TRIGGER IF NOT EXISTS edge_no_self_loop BEFORE INSERT ON edge
WHEN new.sourceId = new.targetId
BEGIN SELECT RAISE(ABORT, 'edge cannot link a node to itself'); END;

CREATE TRIGGER IF NOT EXISTS engine_heartbeat_singleton BEFORE INSERT ON engine_heartbeat
WHEN new.id <> 1
BEGIN SELECT RAISE(ABORT, 'engine_heartbeat is a single-row table'); END;

-- FSM status vocabularies (CONTRACTS C4). Doc 02 §10 owns the transitions; these make an
-- invalid *state* unstorable, which is the half a transition map cannot enforce once raw
-- SQL or a bad migration is in play.
CREATE TRIGGER IF NOT EXISTS task_status_check BEFORE INSERT ON task
WHEN new.status NOT IN ('backlog','planned','active','blocked','review','done','dropped')
BEGIN SELECT RAISE(ABORT, 'invalid task.status'); END;

CREATE TRIGGER IF NOT EXISTS goal_status_check BEFORE INSERT ON goal
WHEN new.status NOT IN ('draft','active','paused','achieved','abandoned')
BEGIN SELECT RAISE(ABORT, 'invalid goal.status'); END;

CREATE TRIGGER IF NOT EXISTS project_status_check BEFORE INSERT ON project
WHEN new.status NOT IN ('proposed','active','paused','done','cancelled')
BEGIN SELECT RAISE(ABORT, 'invalid project.status'); END;

CREATE TRIGGER IF NOT EXISTS job_status_check BEFORE INSERT ON job
WHEN new.status NOT IN ('pending','running','succeeded','failed','quarantined','cancelled')
BEGIN SELECT RAISE(ABORT, 'invalid job.status'); END;

CREATE TRIGGER IF NOT EXISTS agent_run_status_check BEFORE INSERT ON agent_run
WHEN new.status NOT IN ('pending','running','waiting_approval','completed','failed','cancelled','quarantined')
BEGIN SELECT RAISE(ABORT, 'invalid agent_run.status'); END;

CREATE TRIGGER IF NOT EXISTS deal_stage_check BEFORE INSERT ON deal
WHEN new.stage NOT IN ('lead','qualify','propose','negotiate','won','lost')
BEGIN SELECT RAISE(ABORT, 'invalid deal.stage'); END;

CREATE TRIGGER IF NOT EXISTS decision_status_check BEFORE INSERT ON decision
WHEN new.status NOT IN ('draft','open','decided','outcome_pending','closed','abandoned')
BEGIN SELECT RAISE(ABORT, 'invalid decision.status'); END;

-- The LLM budget reservation protocol (CONTRACTS C7) depends on 'reserved' being a real
-- state; a typo here would silently disable the pre-flight reservation.
CREATE TRIGGER IF NOT EXISTS model_call_status_check BEFORE INSERT ON model_call
WHEN new.status NOT IN ('reserved','ok','error','timeout','over_budget')
BEGIN SELECT RAISE(ABORT, 'invalid model_call.status'); END;

-- SRS grades are 0-3 (CONTRACTS C9). Under the 0-5 scale doc 06 originally imported,
-- classic SM-2 would treat a "good" answer (2) as a lapse and silently reset the card.
CREATE TRIGGER IF NOT EXISTS review_log_grade_check BEFORE INSERT ON review_log
WHEN new.grade < 0 OR new.grade > 3
BEGIN SELECT RAISE(ABORT, 'review_log.grade must be 0-3 (again/hard/good/easy)'); END;

-- ADR-019: LLM refinement may not overrule the algorithmic floor by more than 15 points.
-- Enforced in the Zod schema too; enforced here so no path can bypass it.
CREATE TRIGGER IF NOT EXISTS insight_score_delta_check BEFORE INSERT ON insight_score
WHEN new.delta IS NOT NULL AND (new.delta > 15.0 OR new.delta < -15.0)
BEGIN SELECT RAISE(ABORT, 'insight_score.delta exceeds the +/-15 ADR-019 bound'); END;

-- Partial indexes Prisma cannot express. Each targets a query that would otherwise scan.
CREATE INDEX IF NOT EXISTS event_undispatched
  ON event_store(seq) WHERE dispatchedAt IS NULL;          -- the outbox tail
CREATE INDEX IF NOT EXISTS node_live
  ON node(workspaceId, type, lastTouchedAt) WHERE deletedAt IS NULL;  -- live listings
CREATE INDEX IF NOT EXISTS edge_proposed
  ON edge(workspaceId, createdAt) WHERE status = 'proposed';          -- review queue

-- @nexus:raw end -----------------------------------------------------------------
