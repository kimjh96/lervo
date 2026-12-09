// ADR-0744, "A line check at the next tool call": the host-private record of line checks, kept
// beside the turn judgments. A tool hook starts a check as `running`, a detached worker records
// what it found, and a later tool hook marks each finding `deniedAt` as it denies a call for it, so
// a finding denies one call. Each write holds the file's lock, reads it, changes it, and writes it
// back. A `running` check whose worker never finished reads as `unchecked` (`worker_ended`), never
// as kept. It keeps the newest 7 days, at most 2,000 checks.
import { resolve } from "node:path";

import type { OwnerRuleTurnItemKind } from "@lervo/repository-knowledge";
import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  readTurnJudgmentStateFile,
  TURN_JUDGMENT_STATE_ROOT,
  writeTurnJudgmentStateFile,
  type TurnJudgmentUncheckedReason,
} from "./owner-rule-turn-judgments.js";

const STATE_FILE = "turn-line-checks.json";
const LOCK_PATH = `${TURN_JUDGMENT_STATE_ROOT}/${STATE_FILE}.lock`;

/** The record's path under the evidence root. */
export const TURN_LINE_CHECK_RECORD_PATH = `${TURN_JUDGMENT_STATE_ROOT}/${STATE_FILE}`;
export const TURN_LINE_CHECK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAXIMUM_TURN_LINE_CHECKS = 2000;
/** A `running` check older than this was left by a worker that never recorded its result. */
export const TURN_LINE_CHECK_RUNNING_MS = 90_000;

/**
 * Why a check found nothing it could vouch for: a turn judgment's reasons, `worker_ended` for a
 * worker that never recorded a result, `launch_failed` for one that never started, and
 * `turn_unnamed` for words no open turn names.
 */
export type TurnLineCheckUncheckedReason =
  TurnJudgmentUncheckedReason | "worker_ended" | "launch_failed" | "turn_unnamed";

export interface TurnLineCheckViolation {
  ruleId: string;
  kind: OwnerRuleTurnItemKind;
  index: number;
  /** At most 300 characters, from the message it names. */
  quote: string;
}

export interface TurnLineCheck {
  checkId: string;
  /** The digest the turn judgments name the session by. */
  sessionDigest: string;
  agentId: string;
  /** The rules the check was started for: the agent's step-2 language rules. */
  ruleIds: string[];
  startedAt: string;
  updatedAt: string;
  status: "running" | "judged" | "unchecked";
  reason?: TurnLineCheckUncheckedReason;
  /** The turn the words belong to, as the turn judgment keys it; null until the worker names it. */
  turnKey: string | null;
  /** The stretch of the session's transcript it read; null until the worker reads one. */
  transcript: { start: number; end: number } | null;
  violations: TurnLineCheckViolation[];
  /** When a tool call was denied for its violations; absent while none was. */
  deniedAt?: string;
}

export type TurnLineCheckRecord =
  { status: "read"; checks: TurnLineCheck[] } | { status: "unreadable" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isOffset = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const STATUSES = new Set<unknown>(["running", "judged", "unchecked"]);

function violationOf(value: unknown): TurnLineCheckViolation | null {
  if (!isRecord(value)) return null;
  const { ruleId, kind, index, quote } = value;
  if (!isString(ruleId) || (kind !== "message" && kind !== "action")) return null;
  if (!isOffset(index) || !isString(quote)) return null;
  return { ruleId, kind, index, quote };
}

function checkOf(value: unknown): TurnLineCheck | null {
  if (!isRecord(value)) return null;
  const { checkId, sessionDigest, agentId, ruleIds, startedAt, updatedAt, status } = value;
  if (![checkId, sessionDigest, agentId, startedAt, updatedAt].every(isString)) return null;
  if (!Array.isArray(ruleIds) || !ruleIds.every(isString) || !STATUSES.has(status)) return null;
  if (value.reason !== undefined && !isString(value.reason)) return null;
  if (value.turnKey !== null && !isString(value.turnKey)) return null;
  if (value.deniedAt !== undefined && !isString(value.deniedAt)) return null;
  const transcript = value.transcript;
  if (
    transcript !== null &&
    !(isRecord(transcript) && isOffset(transcript.start) && isOffset(transcript.end))
  )
    return null;
  if (!Array.isArray(value.violations)) return null;
  const violations = value.violations.map(violationOf);
  if (violations.includes(null)) return null;
  return {
    checkId: checkId as string,
    sessionDigest: sessionDigest as string,
    agentId: agentId as string,
    ruleIds: ruleIds as string[],
    startedAt: startedAt as string,
    updatedAt: updatedAt as string,
    status: status as TurnLineCheck["status"],
    ...(value.reason === undefined ? {} : { reason: value.reason as TurnLineCheckUncheckedReason }),
    turnKey: value.turnKey as string | null,
    transcript:
      transcript === null
        ? null
        : { start: transcript.start as number, end: transcript.end as number },
    violations: violations as TurnLineCheckViolation[],
    ...(value.deniedAt === undefined ? {} : { deniedAt: value.deniedAt as string }),
  };
}

/** A `running` check past its worker's time reads as `unchecked` (`worker_ended`). */
export function settledTurnLineCheck(check: TurnLineCheck, now: Date): TurnLineCheck {
  return check.status === "running" &&
    now.getTime() - Date.parse(check.updatedAt) > TURN_LINE_CHECK_RUNNING_MS
    ? { ...check, status: "unchecked", reason: "worker_ended" }
    : check;
}

/** The newest 7 days, at most 2,000, oldest first. */
function kept(checks: readonly TurnLineCheck[], now: Date): TurnLineCheck[] {
  return checks
    .filter((check) => now.getTime() - Date.parse(check.startedAt) <= TURN_LINE_CHECK_RETENTION_MS)
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .slice(-MAXIMUM_TURN_LINE_CHECKS);
}

/**
 * Every kept check as it reads at `now`, oldest first, or `unreadable` when the record exists but
 * cannot be read, or holds a check that cannot; a missing record holds none.
 */
export async function readTurnLineChecks(root: string, now: Date): Promise<TurnLineCheckRecord> {
  const file = await readTurnJudgmentStateFile(resolve(root, TURN_LINE_CHECK_RECORD_PATH));
  if (file.status === "missing") return { status: "read", checks: [] };
  if (file.status === "unreadable") return { status: "unreadable" };
  let value: unknown;
  try {
    value = JSON.parse(file.text);
  } catch {
    return { status: "unreadable" };
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.checks))
    return { status: "unreadable" };
  const checks = value.checks.map(checkOf);
  if (checks.includes(null)) return { status: "unreadable" };
  return {
    status: "read",
    checks: kept(
      (checks as TurnLineCheck[]).map((check) => settledTurnLineCheck(check, now)),
      now,
    ),
  };
}

/** The record exists and cannot be read, so nothing writes over it. */
export class TurnLineCheckRecordUnreadableError extends Error {
  constructor() {
    super(
      `The line check record ${TURN_LINE_CHECK_RECORD_PATH} exists but cannot be read; nothing was written over it.`,
    );
    this.name = "TurnLineCheckRecordUnreadableError";
  }
}

/**
 * Changes the record under its lock: `change` gets every kept check as it reads now and returns
 * the checks to write and its own result. The lock wait is at most `waitMs`; past it this throws
 * the lock's contention error, and nothing was written. A record that cannot be read is never
 * written over: this throws `TurnLineCheckRecordUnreadableError`.
 */
export async function updateTurnLineChecks<T>(
  root: string,
  change: (checks: readonly TurnLineCheck[]) => { checks: readonly TurnLineCheck[]; result: T },
  options: { now: Date; waitMs: number },
): Promise<T> {
  return withSqliteFileLock(
    resolve(root, LOCK_PATH),
    async () => {
      const record = await readTurnLineChecks(root, options.now);
      if (record.status === "unreadable") throw new TurnLineCheckRecordUnreadableError();
      const { checks, result } = change(record.checks);
      const text = `${JSON.stringify({ schemaVersion: 1, checks: kept(checks, options.now) })}\n`;
      await writeTurnJudgmentStateFile(root, STATE_FILE, text);
      return result;
    },
    { waitMs: Math.max(0, options.waitMs) },
  );
}
