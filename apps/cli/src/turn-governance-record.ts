import { resolve } from "node:path";

import { readPrivateRecord, writePrivateRecord } from "@lervo/repository-knowledge-runtime";

import { withPrivateFileLock } from "./private-file-lock.js";
import { PRIVATE_STATE_DIRECTORY } from "./private-state-file.js";
import type { CodePathsUnknownReason } from "./turn-governance-edited-canon.js";
import type { TurnGovernanceCounts } from "./turn-governance-tally.js";

const STATE = "turn-governance.json";
/**
 * More than the turns, hours, and pending checks `recordTurnGovernance` keeps take, each check naming
 * at most 14 paths of up to 4 KiB, so what its counts keep is never over it.
 */
const MAXIMUM_STATE_BYTES = 4 * 1024 * 1024;

/** A provider session's newest check, until one of that session's later owner turns shows it. */
interface PendingTurnGovernance {
  /** The digest of the turn's provider session (ADR-0669); only that session is shown it. */
  session: string;
  turnKey: string;
  at: string;
  /** `no_query` names a turn that changed canon-named paths without a query; absent means `missed`. */
  kind?: "missed" | "no_query";
  changed: string[];
  missed: string[];
  /** ADR-0862: changed code paths no governing document names, and where to name them. */
  unnamed?: string[];
  nameIn?: string[];
  /** ADR-1023: why the turn's code paths could not be judged; absent when they were. */
  unjudged?: CodePathsUnknownReason;
  shownAt: string | null;
}

export interface TurnGovernanceState extends TurnGovernanceCounts {
  schemaVersion: 3;
  /** One entry per provider session at most, so one session's turn never shows or clears another's. */
  pending: PendingTurnGovernance[];
}

/** What a prompt says while the turn checks cannot be opened or moved aside. */
export const TURN_GOVERNANCE_UNREAD =
  "Lervo (ADR-0552): turn_governance_unread: the checks of earlier turns could not be read, so this prompt names none of them; Lervo records none until .lervo/state/turn-governance.json can be opened or moved aside.";

/**
 * The turns' counts a stored value holds. One written before `countedSince` kept only its newest
 * turns and not whether it dropped any, so it vouches for no moment before its oldest.
 */
function countsOf(value: Partial<TurnGovernanceCounts>): TurnGovernanceCounts {
  const turns = value.turns ?? [];
  const oldest = turns.reduce<string | null>(
    (found, turn) => (found === null || Date.parse(turn.at) < Date.parse(found) ? turn.at : found),
    null,
  );
  return { turns, hours: value.hours ?? [], countedSince: value.countedSince ?? oldest };
}

/** The state a stored value holds, or null for one no version this code knows wrote. */
function turnGovernanceStateOf(stored: unknown): TurnGovernanceState | null {
  const value = stored as
    (Partial<TurnGovernanceCounts> & { schemaVersion?: unknown; pending?: unknown }) | null;
  if (value === null || !Array.isArray(value.turns)) return null;
  if (value.hours !== undefined && !Array.isArray(value.hours)) return null;
  const counts = countsOf(value);
  // Version 2 differs only in what its turns counted, and each turn says which check wrote it.
  if ((value.schemaVersion === 3 || value.schemaVersion === 2) && Array.isArray(value.pending))
    return { schemaVersion: 3, ...counts, pending: value.pending as PendingTurnGovernance[] };
  // Version 1 kept one pending check without its session, so no session can claim it.
  return value.schemaVersion === 1 ? { schemaVersion: 3, ...counts, pending: [] } : null;
}

/**
 * Null before the first check. Nothing else holds the turns' counts and the checks not yet shown,
 * and each update writes the whole file, so one that does not read is moved aside, never written
 * over. One that cannot be opened throws.
 */
export async function readTurnGovernance(root: string): Promise<TurnGovernanceState | null> {
  return turnGovernanceStateOf(
    await readPrivateRecord(
      root,
      PRIVATE_STATE_DIRECTORY,
      STATE,
      MAXIMUM_STATE_BYTES,
      (value) => turnGovernanceStateOf(value) !== null,
    ),
  );
}

/**
 * Reads, changes, and writes the state as one writer: each session's Stop and each prompt that
 * showed a check write the whole file, so without the lock two that overlap lose one of their
 * changes, such as another session's check or a shown mark (Orin, #1834). `change` returns null
 * to write nothing.
 */
export async function updateTurnGovernance(
  root: string,
  change: (
    state: TurnGovernanceState | null,
  ) => TurnGovernanceState | null | Promise<TurnGovernanceState | null>,
): Promise<void> {
  await withPrivateFileLock(resolve(root, PRIVATE_STATE_DIRECTORY, STATE), async () => {
    const next = await change(await readTurnGovernance(root));
    if (next !== null)
      await writePrivateRecord(root, PRIVATE_STATE_DIRECTORY, STATE, next, MAXIMUM_STATE_BYTES);
  });
}
