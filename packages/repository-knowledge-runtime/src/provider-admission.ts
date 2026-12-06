import { mkdir, lstat, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";

import { sha256 } from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { sqliteRow, sqliteRows } from "./sqlite-row.js";
import { providerPauseReprobeAt } from "./provider-pause-backoff.js";
import {
  admissionOwnerAlive as alive,
  queryKnowledgeProviderAdmissionState,
} from "./provider-admission-query.js";
import {
  createForegroundShareTable,
  foregroundShareNextAt,
  latestForegroundShareGrant,
  KNOWLEDGE_FOREGROUND_YIELD,
  recordForegroundShareGrant,
  type KnowledgeProviderAdmissionMode,
} from "./foreground-share.js";

async function database(directory: string): Promise<DatabaseSync> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const parent = await lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink())
    throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  const path = resolve(directory, "admission.sqlite");
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink())
      throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  await chmod(path, 0o600);
  db.exec(`CREATE TABLE IF NOT EXISTS requests (
    repository_hash TEXT PRIMARY KEY, owner_pid INTEGER NOT NULL, requested_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL, provider TEXT, purpose TEXT, nonce TEXT, acquired_at INTEGER, expires_at INTEGER
  ); CREATE TABLE IF NOT EXISTS provider_pauses (
    provider TEXT PRIMARY KEY, reason TEXT NOT NULL, observation_hash TEXT NOT NULL,
    observed_at INTEGER NOT NULL, reset_at INTEGER
  )`);
  if (
    !sqliteRows(db.prepare("PRAGMA table_info(requests)").all()).some(
      (row) => row.name === "provider",
    )
  )
    db.exec("ALTER TABLE requests ADD COLUMN provider TEXT");
  if (
    !sqliteRows(db.prepare("PRAGMA table_info(requests)").all()).some(
      (row) => row.name === "purpose",
    )
  )
    db.exec("ALTER TABLE requests ADD COLUMN purpose TEXT");
  db.exec(
    "CREATE TABLE IF NOT EXISTS provider_recoveries(provider TEXT PRIMARY KEY, observation_hash TEXT NOT NULL, observed_at INTEGER NOT NULL)",
  );
  const pauseColumns = sqliteRows(db.prepare("PRAGMA table_info(provider_pauses)").all());
  if (!pauseColumns.some((row) => row.name === "reprobe_attempts"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN reprobe_attempts INTEGER NOT NULL DEFAULT 0");
  if (!pauseColumns.some((row) => row.name === "last_reprobe_at"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN last_reprobe_at INTEGER");
  createForegroundShareTable(db);
  return db;
}

interface AdmissionRow {
  repository_hash: string;
  owner_pid: number;
  provider: string | null;
  purpose: string | null;
  requested_at: number;
  last_seen_at: number;
  nonce: string | null;
  acquired_at: number | null;
  expires_at: number | null;
}

function rows(db: DatabaseSync): AdmissionRow[] {
  return db
    .prepare("SELECT * FROM requests ORDER BY requested_at, repository_hash")
    .all() as unknown as AdmissionRow[];
}

/** An explicit probe, or a due automatic reprobe of an unknown-reset pause, passes the pause. */
function pauseBypassed(
  pause: Record<string, unknown>,
  purpose: string | null | undefined,
  now: number,
): boolean {
  return (
    purpose === "availability_probe" ||
    (purpose === "pause_reprobe" && pause.reset_at === null && providerPauseReprobeAt(pause) <= now)
  );
}

/**
 * How a call is admitted: by the host's idle limit, the foreground share, or, while a turn runs,
 * as a placement or a turn rejudgment outside the share's spacing.
 */
function admissionMode(
  liveWorkPending: boolean,
  purpose: string | undefined,
): KnowledgeProviderAdmissionMode {
  if (!liveWorkPending) return "idle";
  if (purpose === "owner_rule_placement" || purpose === "owner_rule_turn_rejudge") return purpose;
  return "foreground_share";
}

/** Whether a call the foreground share would admit is refused because the share is spent. */
function shareRefuses(db: DatabaseSync, now: number): boolean {
  return foregroundShareNextAt(latestForegroundShareGrant(db), now) !== null;
}

/**
 * A refused request leaves no waiting row behind, so it never holds the queue for a call it will
 * not make. Commits the admission transaction and returns that it is no longer open.
 */
function withdrawWaitingRequest(db: DatabaseSync, repositoryHash: string): false {
  db.prepare("DELETE FROM requests WHERE repository_hash = ? AND nonce IS NULL").run(
    repositoryHash,
  );
  db.exec("COMMIT");
  return false;
}

/**
 * One shared host authority admits at most two background calls, with oldest-waiter fairness.
 * While a foreground turn runs, it admits only the foreground share: one call at a time, at most
 * one per share interval. A call the share refuses throws `knowledge_foreground_yield`; null
 * stays host capacity (ADR-0675). A placement call for a new owner rule text skips the interval
 * and leaves the share untouched, but still runs one at a time and waits for a pause (ADR-0733);
 * so does a call that judges an unchecked turn again (ADR-0745).
 */
export async function acquireKnowledgeProviderAdmission(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  /**
   * `owner_rule_placement`: a scope call for an owner rule text an applied statement marked
   * and no derivation has decided, which a running turn's share spacing does not hold
   * (ADR-0733). Pauses and the one-call limit still apply, and it records no share grant.
   */
  /**
   * `owner_rule_turn_rejudge`: a call that judges a turn its `Stop` left unchecked (ADR-0738).
   * Turns run nearly all day, so it is admitted while one runs on the placement's terms: outside
   * the share's spacing, one call at a time, pauses applied, and no share grant (ADR-0745).
   */
  purpose?:
    "availability_probe" | "pause_reprobe" | "owner_rule_placement" | "owner_rule_turn_rejudge";
  liveWorkPending: () => Promise<boolean>;
  directory?: string;
  now?: () => Date;
}): Promise<null | { release(): Promise<void>; observationHash: string }> {
  const liveWorkPending = await input.liveWorkPending();
  const directory =
    input.directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission");
  const db = await database(directory);
  const repositoryHash = sha256(resolve(input.repositoryRoot));
  const now = (input.now ?? (() => new Date()))().getTime();
  const nonce = randomUUID();
  let transactionOpen = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    transactionOpen = true;
    const mode = admissionMode(liveWorkPending, input.purpose);
    if (mode === "foreground_share" && shareRefuses(db, now)) {
      transactionOpen = withdrawWaitingRequest(db, repositoryHash);
      throw new KnowledgeConvergenceRuntimeError(KNOWLEDGE_FOREGROUND_YIELD);
    }
    const maximum = mode === "idle" ? 2 : 1;
    const pause = sqliteRow(
      db.prepare("SELECT * FROM provider_pauses WHERE provider = ?").get(input.provider),
    );
    if (
      pause !== undefined &&
      (pause.reset_at === null || typeof pause.reset_at !== "number" || pause.reset_at > now) &&
      !pauseBypassed(pause, input.purpose, now)
    ) {
      transactionOpen = withdrawWaitingRequest(db, repositoryHash);
      throw new KnowledgeConvergenceRuntimeError("knowledge_provider_paused");
    }
    if (pause !== undefined && typeof pause.reset_at === "number" && pause.reset_at <= now)
      db.prepare("DELETE FROM provider_pauses WHERE provider = ?").run(input.provider);
    for (const row of rows(db)) {
      const deadline = row.expires_at ?? row.last_seen_at + 60_000;
      if (!alive(row.owner_pid) || (row.nonce === null && deadline <= now))
        db.prepare("DELETE FROM requests WHERE repository_hash = ? AND owner_pid = ?").run(
          row.repository_hash,
          row.owner_pid,
        );
    }
    if (
      rows(db).length >= 1_024 &&
      sqliteRow(
        db
          .prepare("SELECT repository_hash FROM requests WHERE repository_hash = ?")
          .get(repositoryHash),
      ) === undefined
    ) {
      db.exec("COMMIT");
      transactionOpen = false;
      return null;
    }
    const own = rows(db).find((row) => row.repository_hash === repositoryHash);
    // This repository already holds a call, or another live process waits for it.
    if (
      own?.nonce != null ||
      (own !== undefined && own.owner_pid !== process.pid && alive(own.owner_pid))
    ) {
      db.exec("COMMIT");
      transactionOpen = false;
      return null;
    }
    db.prepare(
      `INSERT INTO requests(repository_hash,owner_pid,requested_at,last_seen_at,provider,purpose) VALUES(?,?,?,?,?,?)
      ON CONFLICT(repository_hash) DO UPDATE SET owner_pid=excluded.owner_pid,last_seen_at=excluded.last_seen_at,provider=excluded.provider,purpose=excluded.purpose`,
    ).run(repositoryHash, process.pid, now, now, input.provider, input.purpose ?? null);
    const pending = rows(db);
    const active = pending.filter((row) => row.nonce !== null);
    const paused = new Map(
      sqliteRows(
        db.prepare("SELECT * FROM provider_pauses WHERE reset_at IS NULL OR reset_at > ?").all(now),
      ).map((row) => [String(row.provider), row]),
    );
    const first = pending.find((row) => {
      const providerPause = paused.get(row.provider ?? "");
      return (
        row.nonce === null &&
        (providerPause === undefined || pauseBypassed(providerPause, row.purpose, now))
      );
    });
    if (active.length >= maximum || first?.repository_hash !== repositoryHash) {
      db.exec("COMMIT");
      transactionOpen = false;
      // The share runs one call at a time; a full host without a running turn is capacity.
      if (mode !== "idle" && active.length >= 1)
        throw new KnowledgeConvergenceRuntimeError(KNOWLEDGE_FOREGROUND_YIELD);
      return null;
    }
    db.prepare(
      "UPDATE requests SET nonce=?, acquired_at=?, expires_at=? WHERE repository_hash=? AND nonce IS NULL",
    ).run(nonce, now, now + 10 * 60_000, repositoryHash);
    if (mode === "foreground_share") recordForegroundShareGrant(db, repositoryHash, now);
    if (input.purpose === "pause_reprobe" && pause?.reset_at === null)
      db.prepare(
        "UPDATE provider_pauses SET reprobe_attempts=MIN(32,reprobe_attempts+1),last_reprobe_at=? WHERE provider=?",
      ).run(now, input.provider);
    const observationHash = sha256(
      JSON.stringify({
        repositoryHash,
        nonce,
        active: active.length + 1,
        maximum,
        mode,
        acquiredAt: now,
      }),
    );
    db.exec("COMMIT");
    transactionOpen = false;
    let released = false;
    return {
      observationHash,
      release: async () => {
        if (released) return;
        const fresh = await database(directory);
        try {
          fresh
            .prepare(
              "DELETE FROM requests WHERE repository_hash = ? AND nonce = ? AND owner_pid = ?",
            )
            .run(repositoryHash, nonce, process.pid);
          released = true;
        } finally {
          fresh.close();
        }
      },
    };
  } catch (error) {
    if (transactionOpen) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

/** Unknown reset times never expire by guessing; a fresh normalized observation is required. */
export async function pauseKnowledgeProvider(input: {
  provider: "codex" | "claude";
  reason: "quota" | "authentication";
  observationHash: string;
  resetAt: string | null;
  directory?: string;
  now?: Date;
}): Promise<void> {
  if (
    !/^sha256:[a-f0-9]{64}$/u.test(input.observationHash) ||
    (input.resetAt !== null && !Number.isFinite(Date.parse(input.resetAt)))
  )
    throw new KnowledgeConvergenceRuntimeError("knowledge_job_source_invalid");
  const db = await database(
    input.directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission"),
  );
  try {
    db.prepare(
      `INSERT INTO provider_pauses(provider,reason,observation_hash,observed_at,reset_at) VALUES(?,?,?,?,?)
      ON CONFLICT(provider) DO UPDATE SET reason=excluded.reason,observation_hash=excluded.observation_hash,observed_at=excluded.observed_at,reset_at=excluded.reset_at,
      reprobe_attempts=CASE WHEN provider_pauses.reset_at IS NULL AND excluded.reset_at IS NULL THEN provider_pauses.reprobe_attempts ELSE 0 END,
      last_reprobe_at=CASE WHEN provider_pauses.reset_at IS NULL AND excluded.reset_at IS NULL THEN provider_pauses.last_reprobe_at ELSE NULL END`,
    ).run(
      input.provider,
      input.reason,
      input.observationHash,
      (input.now ?? new Date()).getTime(),
      input.resetAt === null ? null : Date.parse(input.resetAt),
    );
  } finally {
    db.close();
  }
}

/** An explicit native observation can clear a pause; expiry alone clears only an observed reset. */
export async function knowledgeProviderAdmissionState(input: {
  provider: "codex" | "claude";
  directory?: string;
  now?: Date;
}): Promise<{
  paused: boolean;
  observationHash: string | null;
  resetAt: string | null;
  activeCalls: number;
  observedAt: string | null;
  reason: "quota" | "authentication" | null;
  nextReprobeAt: string | null;
  foregroundShareNextAt: string | null;
}> {
  const db = await database(
    input.directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission"),
  );
  try {
    return queryKnowledgeProviderAdmissionState(db, input.provider, input.now ?? new Date());
  } finally {
    db.close();
  }
}

/** Compare the pause observed before a native probe; never erase a newer quota or authentication failure. */
export async function settleKnowledgeProviderProbe(input: {
  provider: "codex" | "claude";
  priorObservationHash: string | null;
  priorObservedAt: string | null;
  observationHash: string;
  directory?: string;
}): Promise<boolean> {
  if (!/^sha256:[a-f0-9]{64}$/u.test(input.observationHash))
    throw new KnowledgeConvergenceRuntimeError("knowledge_job_source_invalid");
  const db = await database(
    input.directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission"),
  );
  try {
    db.exec("BEGIN IMMEDIATE");
    const current = sqliteRow(
      db.prepare("SELECT * FROM provider_pauses WHERE provider=?").get(input.provider),
    );
    if (
      current &&
      (current.observation_hash !== input.priorObservationHash ||
        new Date(Number(current.observed_at)).toISOString() !== input.priorObservedAt)
    ) {
      db.exec("COMMIT");
      return false;
    }
    db.prepare("DELETE FROM provider_pauses WHERE provider=?").run(input.provider);
    db.prepare(
      "INSERT INTO provider_recoveries VALUES(?,?,?) ON CONFLICT(provider) DO UPDATE SET observation_hash=excluded.observation_hash,observed_at=excluded.observed_at",
    ).run(input.provider, input.observationHash, Date.now());
    db.exec("COMMIT");
    return true;
  } finally {
    db.close();
  }
}

export type KnowledgeProviderAdmissionState = Awaited<
  ReturnType<typeof knowledgeProviderAdmissionState>
>;
