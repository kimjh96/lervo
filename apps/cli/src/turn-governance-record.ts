import { resolve } from "node:path";

import { readPrivateRecord, writePrivateRecord } from "@lervo/repository-knowledge-runtime";

import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { PRIVATE_STATE_DIRECTORY } from "./private-state-file.js";
import type { UntoldCheckout } from "./terminal-turn-changes.js";

const STATE = "turn-governance.json";
/**
 * More than the turns and pending checks `recordTurnGovernance` keeps take, each check naming at most
 * 14 paths of up to 4 KiB, so what its counts keep is never over it.
 */
const MAXIMUM_STATE_BYTES = 4 * 1024 * 1024;

/**
 * One repository-changing turn: the changed paths canon names, the selected canon that governs them,
 * what it missed, and whether it queried (ADR-0852, section 5). A record without `namedCount` was
 * written by the ADR-0552 check, which counted every naming document as governing; it is kept until
 * it ages out but no longer counted.
 */
export interface TurnGovernanceRecord {
  /** The prepared context event of the turn; a retried Stop for it records nothing new. */
  turnKey?: string;
  at: string;
  changedCount: number;
  namedCount?: number;
  governingCount: number;
  /** Sources proven missed; null when none is and some read is unknown, never 0. */
  missedCount: number | null;
  query?: TurnQueryRuns;
  /** ADR-0862: changed code paths, and those a canonical document names; absent before it. */
  codePathCount?: number;
  namedPathCount?: number;
  /** Why the turn's changes in some of its checkouts are in none of these counts. */
  untold?: UntoldCheckout["reason"][];
}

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
  /** ADR-0862: changed code paths no canonical document names, and where to name them. */
  unnamed?: string[];
  nameIn?: string[];
  shownAt: string | null;
}

export interface TurnGovernanceState {
  schemaVersion: 3;
  turns: TurnGovernanceRecord[];
  /** One entry per provider session at most, so one session's turn never shows or clears another's. */
  pending: PendingTurnGovernance[];
}

/** What a prompt says while the turn checks cannot be opened or moved aside. */
export const TURN_GOVERNANCE_UNREAD =
  "Lervo (ADR-0552): turn_governance_unread: the checks of earlier turns could not be read, so this prompt names none of them; Lervo records none until .lervo/state/turn-governance.json can be opened or moved aside.";

/** The state a stored value holds, or null for one no version this code knows wrote. */
function turnGovernanceStateOf(stored: unknown): TurnGovernanceState | null {
  const value = stored as { schemaVersion?: unknown; turns?: unknown; pending?: unknown } | null;
  if (value === null || !Array.isArray(value.turns)) return null;
  const turns = value.turns as TurnGovernanceRecord[];
  // Version 2 differs only in what its turns counted, and each turn says which check wrote it.
  if ((value.schemaVersion === 3 || value.schemaVersion === 2) && Array.isArray(value.pending))
    return { schemaVersion: 3, turns, pending: value.pending as PendingTurnGovernance[] };
  // Version 1 kept one pending check without its session, so no session can claim it.
  return value.schemaVersion === 1 ? { schemaVersion: 3, turns, pending: [] } : null;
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
