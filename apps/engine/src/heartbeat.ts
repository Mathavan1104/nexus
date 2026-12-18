import type { NexusDb } from '@nexus/db'

/**
 * The engine heartbeat (doc 02 §14, CONTRACTS C11).
 *
 * `web` cannot see the engine process — they share a database, not a socket (ADR-002).
 * So "is the engine alive?" is answerable only if the engine says so, periodically, in
 * the one place both processes can read.
 *
 * This matters more than it looks. NEXUS's value comes from work that happens while
 * nobody is watching; when the engine dies, nothing errors — briefings simply stop
 * arriving, and a user would reasonably conclude the product does not work rather than
 * that a process needs restarting. The heartbeat is what turns silent failure into a
 * visible one.
 */

/** Beat interval. `systemInfo` treats >30 s (three missed beats) as down. */
export const HEARTBEAT_INTERVAL_MS = 10_000

export interface HeartbeatHandle {
  stop(): void
}

export function startHeartbeat(db: NexusDb, version = '0.0.0'): HeartbeatHandle {
  const bootedAt = new Date().toISOString()

  const write = (): void => {
    try {
      db.sqlite
        .prepare(
          `INSERT INTO engine_heartbeat (id, pid, bootedAt, beatAt, ephemeralPubKey, version)
           VALUES (1, ?, ?, ?, '', ?)
           ON CONFLICT(id) DO UPDATE SET
             pid = excluded.pid,
             bootedAt = excluded.bootedAt,
             beatAt = excluded.beatAt,
             version = excluded.version`,
        )
        .run(process.pid, bootedAt, new Date().toISOString(), version)
    } catch {
      // A failed beat must never take the engine down: the worst outcome of a missed
      // write is a chip that says "down" for ten seconds, which is strictly better than
      // an engine that exits because it could not report that it was alive.
    }
  }

  write() // Beat immediately, so the UI reflects a restart without a 10 s blind spot.
  const timer = setInterval(write, HEARTBEAT_INTERVAL_MS)
  timer.unref?.()

  return {
    stop() {
      clearInterval(timer)
      // Clear the row on a clean shutdown so the UI says "down" at once rather than
      // waiting out the staleness window. A crash leaves it stale — which is correct,
      // because a crash is exactly when the staleness check should do the work.
      try {
        db.sqlite.prepare('DELETE FROM engine_heartbeat WHERE id = 1').run()
      } catch {
        // Shutting down anyway.
      }
    },
  }
}
