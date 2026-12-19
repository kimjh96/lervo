import { resolve } from "node:path";

import type { GoverningIndex } from "@lervo/repository-knowledge";

import { withPrivateFileLock } from "./private-file-lock.js";
import {
  PRIVATE_STATE_DIRECTORY,
  readPrivateStateJson,
  writePrivateStateJson,
} from "./private-state-file.js";
import type { TurnFileSteps } from "./terminal-turn-reads.js";
import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import { turnGovernanceVerdict } from "./turn-governance-verdict.js";

const INDEX = "governing-index.json";
const STATE = "turn-governance.json";
const WINDOW_MS = 7 * 86_400_000;
const MAXIMUM_TURNS = 500;
const MAXIMUM_SHOWN_DOCUMENTS = 5;
const MAXIMUM_SHOWN_CHANGES = 3;
/** Provider sessions whose unshown check is kept; the oldest go first. */
const MAXIMUM_PENDING_SESSIONS = 64;

/**
 * One repository-changing turn: the changed paths canon names, the selected canon that governs them,
 * what it missed, and whether it queried (ADR-0852, section 5). A record without `query` was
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
  /** Null when the turn's reads were not observed, so its misses are unknown, never 0. */
  missedCount: number | null;
  query?: TurnQueryRuns;
}

/** A provider session's newest turn's check, until that session's next owner turn shows it. */
interface PendingTurnGovernance {
  /** The provider session whose Stop recorded it; only that session's next prompt shows it. */
  session: string;
  turnKey: string;
  at: string;
  /** `no_query` names a turn that changed canon-named paths without a query; absent means `missed`. */
  kind?: "missed" | "no_query";
  changed: string[];
  missed: string[];
  shownAt: string | null;
}

export interface TurnGovernanceState {
  schemaVersion: 3;
  turns: TurnGovernanceRecord[];
  /** One entry per provider session at most, so one session's Stop never shows or clears another's. */
  pending: PendingTurnGovernance[];
}

export async function writeGoverningIndex(root: string, index: GoverningIndex): Promise<void> {
  await writePrivateStateJson(root, INDEX, { schemaVersion: 1, ...index });
}

export async function governingIndexPresent(root: string): Promise<boolean> {
  return (await readGoverningIndex(root)) !== null;
}

export async function readGoverningIndex(root: string): Promise<GoverningIndex | null> {
  const value = (await readPrivateStateJson(root, INDEX, 4 * 1024 * 1024)) as
    (GoverningIndex & { schemaVersion?: unknown }) | null;
  return value?.schemaVersion === 1 &&
    Array.isArray(value.documents) &&
    value.entries !== null &&
    typeof value.entries === "object"
    ? value
    : null;
}

export async function readTurnGovernance(root: string): Promise<TurnGovernanceState | null> {
  const value = (await readPrivateStateJson(root, STATE, 256 * 1024)) as {
    schemaVersion?: unknown;
    turns?: unknown;
    pending?: unknown;
  } | null;
  if (value === null || !Array.isArray(value.turns)) return null;
  const turns = value.turns as TurnGovernanceRecord[];
  // Version 2 differs only in what its turns counted, and each turn says which check wrote it.
  if ((value.schemaVersion === 3 || value.schemaVersion === 2) && Array.isArray(value.pending))
    return { schemaVersion: 3, turns, pending: value.pending as PendingTurnGovernance[] };
  // Version 1 kept one pending check without its session, so no session can claim it.
  return value.schemaVersion === 1 ? { schemaVersion: 3, turns, pending: [] } : null;
}

/**
 * At Stop, the turn's check over the canon it selected (ADR-0852, section 5; ADR-0552 before it). A
 * missing index records nothing, so absence never reads as zero.
 */
export async function recordTurnGovernance(input: {
  root: string;
  /** The provider session of the turn; its next prompt, and only that, is shown the check. */
  session: string;
  turnKey: string;
  changedPaths: readonly string[];
  selectedPaths: readonly string[];
  steps: TurnFileSteps;
  query: TurnQueryRuns;
  checkout: string;
  at: string;
}): Promise<void> {
  if (input.changedPaths.length === 0) return;
  const index = await readGoverningIndex(input.root);
  if (index === null) return;
  const verdict = turnGovernanceVerdict({ ...input, index });
  const missed = verdict.missed ?? [];
  const noQuery = verdict.query === "none" && verdict.namedChanges.length > 0;
  await updateTurnGovernance(input.root, (previous) => {
    // A retried Stop may have lost its turn selection, so only the first record of a turn counts.
    if (previous?.turns.some((turn) => turn.turnKey === input.turnKey)) return null;
    const start = Date.parse(input.at) - WINDOW_MS;
    const turns = [
      ...(previous?.turns ?? []).filter((turn) => Date.parse(turn.at) >= start),
      {
        turnKey: input.turnKey,
        at: input.at,
        changedCount: new Set(input.changedPaths).size,
        namedCount: verdict.namedChanges.length,
        governingCount: verdict.governing.length,
        missedCount: verdict.missed === null ? null : verdict.missed.length,
        query: verdict.query,
      },
    ].slice(-MAXIMUM_TURNS);
    // A session's newer turn replaces its own check, even when it missed nothing; other sessions'
    // unshown checks stay until their own next prompt or until they age out.
    const pending = [
      ...(previous?.pending ?? []).filter(
        (entry) => entry.session !== input.session && Date.parse(entry.at) >= start,
      ),
      ...(missed.length > 0
        ? [
            {
              session: input.session,
              turnKey: input.turnKey,
              at: input.at,
              kind: "missed" as const,
              changed: verdict.governedChanges.slice(0, MAXIMUM_SHOWN_CHANGES),
              missed: missed.slice(0, MAXIMUM_SHOWN_DOCUMENTS),
              shownAt: null,
            },
          ]
        : noQuery
          ? [
              {
                session: input.session,
                turnKey: input.turnKey,
                at: input.at,
                kind: "no_query" as const,
                changed: verdict.namedChanges.slice(0, MAXIMUM_SHOWN_CHANGES),
                missed: [],
                shownAt: null,
              },
            ]
          : []),
    ]
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
      .slice(-MAXIMUM_PENDING_SESSIONS);
    return { schemaVersion: 3, turns, pending };
  });
}

/**
 * Reads, changes, and writes the state as one writer: each session's Stop and each prompt that
 * showed a check write the whole file, so without the lock two that overlap lose one of their
 * changes, such as another session's check or a shown mark (Orin, #1834). `change` returns null
 * to write nothing.
 */
async function updateTurnGovernance(
  root: string,
  change: (state: TurnGovernanceState | null) => TurnGovernanceState | null,
): Promise<void> {
  await withPrivateFileLock(resolve(root, PRIVATE_STATE_DIRECTORY, STATE), async () => {
    const next = change(await readTurnGovernance(root));
    if (next !== null) await writePrivateStateJson(root, STATE, next);
  });
}

/** The session's unshown check for its next owner turn, or null when it has none. */
export function pendingTurnGovernance(
  state: TurnGovernanceState | null,
  session: string,
): { session: string; pendingAt: string; line: string } | null {
  const pending = state?.pending.find((entry) => entry.session === session);
  if (pending === undefined || pending.shownAt !== null) return null;
  return {
    session,
    pendingAt: pending.at,
    line:
      pending.kind === "no_query"
        ? `Lervo check: this session's last turn changed ${pending.changed.join(", ")}, which canon names, without a knowledge query. Run lervo knowledge query for the change before building on it.`
        : `Lervo check: this session's last turn changed ${pending.changed.join(", ")} without first reading the selected canon that names it: ${pending.missed.join(", ")}. Verify the change against these sources before building on it.`,
  };
}

/** Marks only the check this session's turn showed; a newer one, or another session's, stays. */
export async function markTurnGovernanceShown(
  root: string,
  session: string,
  pendingAt: string,
  at: string,
): Promise<void> {
  await updateTurnGovernance(root, (state) => {
    const index =
      state?.pending.findIndex(
        (entry) => entry.session === session && entry.at === pendingAt && entry.shownAt === null,
      ) ?? -1;
    if (state === null || index < 0) return null;
    return {
      ...state,
      pending: state.pending.map((entry, position) =>
        position === index ? { ...entry, shownAt: at } : entry,
      ),
    };
  });
}

/** The seven-day counts of the check (ADR-0852, section 5), each with its unknowns apart. */
export interface TurnGovernanceSummary {
  /** Turns that changed a path canon names. */
  namedTurnCount: number;
  /** Of those, turns that ran no knowledge query, and turns whose query runs are unknown. */
  noQueryTurnCount: number;
  queryUnknownTurnCount: number;
  /** Turns whose changes selected canon governs and whose reads were observed, and those that missed it. */
  governedTurnCount: number;
  missedTurnCount: number;
  /** Turns whose changes selected canon governs but whose reads are unknown. */
  missedUnknownTurnCount: number;
}

/** Counts only turns this check recorded; the ADR-0552 check's records count nothing. */
export function turnGovernanceSummary(
  state: TurnGovernanceState | null,
  now: Date,
): TurnGovernanceSummary | null {
  if (state === null) return null;
  const start = now.getTime() - WINDOW_MS;
  const named = state.turns.filter(
    (turn) =>
      turn.query !== undefined &&
      (turn.namedCount ?? 0) > 0 &&
      Date.parse(turn.at) >= start &&
      Date.parse(turn.at) <= now.getTime(),
  );
  const governed = named.filter((turn) => turn.governingCount > 0);
  const observed = governed.filter((turn) => turn.missedCount !== null);
  return {
    namedTurnCount: named.length,
    noQueryTurnCount: named.filter((turn) => turn.query === "none").length,
    queryUnknownTurnCount: named.filter((turn) => turn.query === "unknown").length,
    governedTurnCount: observed.length,
    missedTurnCount: observed.filter((turn) => (turn.missedCount ?? 0) > 0).length,
    missedUnknownTurnCount: governed.length - observed.length,
  };
}
