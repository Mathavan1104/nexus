import type { Database as SqliteDatabase } from 'better-sqlite3'

/**
 * The raw-SQL companion schema (doc 03 §4) — everything Prisma cannot express.
 *
 * Doc 03 §1.9 specifies that this DDL lives inside `-- @nexus:raw` fences appended to the
 * generated `migration.sql`, so there is one migration history and one ordering rather
 * than a second tool with its own state. This module is the single source of that SQL:
 * the migration appends it, and tests apply it to a scratch database. Keeping it in one
 * place is what stops the two copies from drifting.
 *
 * Contents:
 *   - chunk + chunk_fts   — FTS5 at chunk grain (CONTRACTS C8), with sync triggers
 *   - node_alias          — query expansion (04 §3.1)
 *   - edge_kind_weight    — spreading-activation weights as data, not code (CONTRACTS C3)
 *   - edge_bidir          — the view that makes inverse edges free instead of stored
 *   - CHECK triggers      — enum defence in depth (doc 03 §4.4)
 */
export const RAW_COMPANION_SQL = `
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
`

/**
 * Apply the companion schema. Idempotent (every statement is IF NOT EXISTS / OR REPLACE),
 * so it is safe to run on every boot as a self-heal — and it is exactly what the
 * migration file appends.
 */
export function applyRawCompanion(sqlite: SqliteDatabase): void {
  sqlite.exec(RAW_COMPANION_SQL)
}
