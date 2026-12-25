// How one turn is written to the turn judgment record (ADR-0738, ADR-0757): the entry a turn starts
// as, the turn opened before any call, every write within the time the judgment has left, and the
// note of a turn the record could not hold. What the judgment decides is turn-judgment-stop.ts's.
import { SQLITE_FILE_LOCK_WAIT_MS } from "@lervo/sqlite-connection";
import type { TurnJudgmentEntry } from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import type { TurnIdentity, TurnJudgmentStopInput } from "./turn-judgment-stop.js";
import { judgmentRecordDeadline, TURN_JUDGMENT_MINIMUM_MS } from "./turn-judgment-time.js";

export function pendingEntry(
  input: TurnJudgmentStopInput,
  turn: TurnIdentity,
  now: Date,
): TurnJudgmentEntry {
  return {
    turnKey: turn.turnKey,
    at: now.toISOString(),
    updatedAt: now.toISOString(),
    agentId: turn.agent?.agentId ?? null,
    sessionDigest: turn.sessionDigest,
    session: { id: input.providerSessionId, conversationId: turn.agent?.conversationId ?? null },
    turnDigest: turn.turnDigest,
    provider: input.provider,
    judge: null,
    status: "pending",
    rules: [],
    violations: [],
    transcript: turn.transcript,
  };
}

export const uncheckedEntry = (
  entry: TurnJudgmentEntry,
  reason: NonNullable<TurnJudgmentEntry["reason"]>,
  now: Date,
): TurnJudgmentEntry => ({ ...entry, status: "unchecked", reason, updatedAt: now.toISOString() });

/**
 * Writes entries within what the judgment has left: the turn keys written, or null when the record
 * could not be written. `only`, `readAs`, and `shape` are `writeTurnJudgments`'s.
 */
export async function record(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  entries: readonly TurnJudgmentEntry[],
  options: {
    waitMs?: number;
    only?: "afterHold";
    readAs?: readonly TurnJudgmentEntry[];
    shape?: (taken: readonly TurnJudgmentEntry[]) => readonly TurnJudgmentEntry[];
  } = {},
): Promise<readonly string[] | null> {
  const { waitMs, ...guard } = options;
  const left = judgmentRecordDeadline(input) - ports.clock();
  try {
    return await ports.writeRecord(input.evidenceRoot, entries, {
      now: ports.now(),
      waitMs: Math.max(0, Math.min(waitMs ?? SQLITE_FILE_LOCK_WAIT_MS, left)),
      ...guard,
    });
  } catch {
    return null;
  }
}

/** A turn the record could not hold: noted where the attention report reads it (rule_71ba2fb3). */
export async function noteUnrecorded(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  turn: TurnIdentity,
  now: Date,
): Promise<void> {
  await ports
    .noteUnrecorded(input.evidenceRoot, {
      at: now.toISOString(),
      sessionDigest: turn.sessionDigest,
      agentId: turn.agent?.agentId ?? null,
    })
    .catch(() => undefined);
}

/**
 * The turn written to the record before any call, with the record's turns and the entry as the
 * record holds it; `null`, with the turn noted, when the record cannot hold it, so no call is made.
 */
export async function openedTurn(
  input: TurnJudgmentStopInput,
  ports: TurnJudgmentStopPorts,
  opening: {
    readonly turn: TurnIdentity;
    readonly pending: TurnJudgmentEntry;
    readonly now: Date;
    readonly left: number;
  },
): Promise<{
  readonly entries: readonly TurnJudgmentEntry[];
  readonly entry: TurnJudgmentEntry;
} | null> {
  const { turn, pending, now, left } = opening;
  // The lock wait comes out of the time left and never leaves less than the minimum.
  const waitMs = left - TURN_JUDGMENT_MINIMUM_MS;
  const held = (await record(input, ports, [pending], { waitMs }))
    ? await ports.readRecord(input.evidenceRoot, now)
    : null;
  // Unreadable since the write: no judgment of it could be recorded either (ADR-0757).
  if (held === null || held.status === "unreadable") {
    await noteUnrecorded(input, ports, turn, now);
    return null;
  }
  // The record starts a turn after what the session's earlier turns read, so no line is judged twice
  // when this turn's marker carried a start already judged (ADR-0744).
  const { transcript } = held.entries.find((item) => item.turnKey === turn.turnKey) ?? pending;
  return { entries: held.entries, entry: { ...pending, transcript } };
}
