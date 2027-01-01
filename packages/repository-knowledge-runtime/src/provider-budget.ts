import type { OutboxStore } from "@lervo/storage-contract";
import { mkdir, lstat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  openSqliteDatabase,
  restrictSqliteFileToOwner,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";
import { canonicalJson, sha256, stableId } from "@lervo/repository-knowledge";
import { convergenceEvaluationContract } from "./evaluation-contract.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { sqliteRow, sqliteRows } from "./sqlite-row.js";

/**
 * One bounded private projection. Reservations survive failures and process restarts under one
 * evaluation logic; ADR-0520 gives each batch a fresh budget once new logic is deployed.
 *
 * A batch whose obligation no event ever closes passes `windowMs`: its spend closes that long after
 * its first reservation, and the next reservation opens a fresh budget (ADR-0536).
 */
export async function reserveConvergenceProviderCall(input: {
  repositoryRoot: string;
  obligationId: string;
  events: OutboxStore;
  batchId: string;
  maximumCalls: number;
  windowMs?: number;
  now?: Date;
}): Promise<number> {
  const directory = resolve(input.repositoryRoot, ".lervo/state/knowledge");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = resolve(directory, "convergence-budgets.sqlite");
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink())
      throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = openSqliteDatabase(path, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  restrictSqliteFileToOwner(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS budgets (batch_hash TEXT PRIMARY KEY, calls INTEGER NOT NULL, obligation_id TEXT)",
  );
  const columns = sqliteRows(db.prepare("PRAGMA table_info(budgets)").all()).map((row) => row.name);
  if (!columns.includes("obligation_id"))
    db.exec("ALTER TABLE budgets ADD COLUMN obligation_id TEXT");
  if (!columns.includes("closes_at")) db.exec("ALTER TABLE budgets ADD COLUMN closes_at INTEGER");
  const now = (input.now ?? new Date()).getTime();
  let transaction = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    transaction = true;
    db.prepare("DELETE FROM budgets WHERE closes_at IS NOT NULL AND closes_at<=?").run(now);
    for (const row of sqliteRows(
      db
        .prepare(
          "SELECT DISTINCT obligation_id FROM budgets WHERE obligation_id IS NOT NULL LIMIT 8192",
        )
        .all(),
    )) {
      const id = String(row.obligation_id);
      const terminal = input.events.get(stableId("evt", [id, "terminal"], 32));
      // A per-change review budget is scoped by the resolution event its job will record.
      if (
        (terminal?.type === "repository.knowledge.convergence.recorded" &&
          terminal.payload.obligationId === id) ||
        input.events.get(id)?.type === "repository.knowledge.resolved"
      )
        db.prepare("DELETE FROM budgets WHERE obligation_id=?").run(id);
    }
    // A windowed obligation's rows spent before windows existed, under this evaluation logic or
    // an earlier one no reservation reads again, have no close yet; their window starts now.
    const windowed =
      input.windowMs === undefined
        ? 0
        : Number(
            db
              .prepare("UPDATE budgets SET closes_at=? WHERE obligation_id=? AND closes_at IS NULL")
              .run(now + input.windowMs, input.obligationId).changes,
          );
    const id = sha256(canonicalJson([input.batchId, convergenceEvaluationContract()]));
    const prior = sqliteRow(
      db.prepare("SELECT calls,closes_at FROM budgets WHERE batch_hash=?").get(id),
    );
    const count = prior === undefined ? 0 : Number(prior.calls);
    const closesAt =
      input.windowMs === undefined
        ? null
        : prior === undefined
          ? now + input.windowMs
          : Number(prior.closes_at);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
    if (count >= input.maximumCalls) {
      if (windowed > 0) {
        db.exec("COMMIT");
        transaction = false;
      }
      throw new KnowledgeConvergenceRuntimeError("normalization_budget_exceeded");
    }
    if (
      prior === undefined &&
      Number(sqliteRow(db.prepare("SELECT count(*) AS count FROM budgets").get())!.count) >= 8192
    )
      throw new KnowledgeConvergenceRuntimeError("knowledge_capacity_unavailable");
    db.prepare(
      "INSERT INTO budgets(batch_hash,calls,obligation_id,closes_at) VALUES(?,?,?,?) ON CONFLICT(batch_hash) DO UPDATE SET calls=excluded.calls,closes_at=excluded.closes_at",
    ).run(id, count + 1, input.obligationId, closesAt);
    db.exec("COMMIT");
    transaction = false;
    return count + 1;
  } catch (error) {
    if (transaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}
