import { resolve } from "node:path";

import {
  knowledgeIntakeDisposition,
  loadKnowledgeIntakePolicy,
  nearestGoverningLevelFor,
  type GoverningIndex,
} from "@lervo/repository-knowledge";

import { withPrivateFileLock } from "./private-file-lock.js";
import { codePathsNamedByEditedCanon } from "./turn-governance-edited-canon.js";
import {
  PRIVATE_STATE_DIRECTORY,
  readPrivateStateJson,
  writePrivateStateJson,
} from "./private-state-file.js";
import type { CheckoutChange, TurnChanges, UntoldCheckout } from "./terminal-turn-changes.js";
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
 * ADR-0862: the changed code paths no canonical document names, in the index or in a document the
 * turn wrote, and the documents to name them in: those naming the nearest directory below the top
 * level, else the canon the turn selected.
 */
function unnamedCodePaths(
  index: GoverningIndex,
  codePaths: readonly string[],
  selectedPaths: readonly string[],
  namedInTurn: ReadonlySet<string>,
): { unnamed: string[]; nameIn: string[] } {
  const unnamed = codePaths.filter(
    (path) => (index.entries[path] ?? []).length === 0 && !namedInTurn.has(path),
  );
  const canon = new Set(index.documents);
  const selected = selectedPaths.filter((path) => canon.has(path));
  const nameIn = new Set<string>();
  for (const path of unnamed) {
    const level = nearestGoverningLevelFor(index, path);
    // A top-level directory such as `apps/` is named by conventions over everything below it.
    const near = level !== null && level.key.includes("/") ? level.documents : selected;
    for (const document of near) nameIn.add(document);
  }
  return { unnamed, nameIn: [...nameIn] };
}

/**
 * ADR-0862: the changed code paths canon could name. A path the knowledge intake policy of its
 * checkout treats as generated, such as a release intent, carries no rule of its own, so no canon is
 * asked to name it. Null when a policy cannot be read, or no checkout told its changes: the turn's
 * code counts are then unknown rather than every path or none.
 */
async function reviewableCodePaths(told: readonly CheckoutChange[]): Promise<string[] | null> {
  if (told.length === 0) return null;
  const paths = new Set<string>();
  for (const change of told) {
    const intake = await loadKnowledgeIntakePolicy(change.checkout).catch(() => null);
    if (intake === null) return null;
    for (const path of change.paths)
      if (!/\.mdx?$/iu.test(path) && knowledgeIntakeDisposition(path, intake) === "reviewable")
        paths.add(path);
  }
  return [...paths];
}

/**
 * As a turn ends, at its Stop or when it is settled without one, the turn's check over the canon it
 * selected (ADR-0852, section 5; ADR-0552 before it).
 * ADR-0862: changed code paths no canonical document names are counted and shown with it. A missing
 * index records nothing, so absence never reads as zero. A turn counts once over all its checkouts,
 * a path changed in two of them once; a checkout whose changes cannot be told leaves its reason.
 */
export async function recordTurnGovernance(input: {
  root: string;
  /** The digest of the turn's provider session; only that session is shown the check. */
  session: string;
  turnKey: string;
  changes: TurnChanges;
  selectedPaths: readonly string[];
  steps: TurnFileSteps;
  query: TurnQueryRuns;
  at: string;
}): Promise<void> {
  const { told, untold } = input.changes;
  const changedPaths = [...new Set(told.flatMap((change) => change.paths))];
  if (changedPaths.length === 0 && untold.length === 0) return;
  const index = await readGoverningIndex(input.root);
  if (index === null) return;
  const verdict = turnGovernanceVerdict({
    ...input,
    index,
    told,
    checkouts: [...told, ...untold].map((entry) => entry.checkout),
  });
  const missed = verdict.missed ?? [];
  const noQuery = verdict.query === "none" && verdict.namedChanges.length > 0;
  const reviewable = await reviewableCodePaths(told);
  const codePaths = reviewable ?? [];
  const namedByEdits = async (paths: readonly string[]) => {
    const named = await Promise.all(
      told.map((change) =>
        codePathsNamedByEditedCanon({
          checkoutRoot: change.checkout,
          changedPaths: change.paths,
          codePaths: paths,
        }),
      ),
    );
    return new Set(named.flatMap((each) => [...each]));
  };
  const namedInTurn = await namedByEdits(codePaths);
  const { unnamed, nameIn } = unnamedCodePaths(index, codePaths, input.selectedPaths, namedInTurn);
  await updateTurnGovernance(input.root, async (previous) => {
    // A retried Stop may have lost its turn selection, so only the first record of a turn counts.
    if (previous?.turns.some((turn) => turn.turnKey === input.turnKey)) return null;
    const start = Date.parse(input.at) - WINDOW_MS;
    const turns = [
      ...(previous?.turns ?? []).filter((turn) => Date.parse(turn.at) >= start),
      {
        turnKey: input.turnKey,
        at: input.at,
        changedCount: changedPaths.length,
        namedCount: verdict.namedChanges.length,
        governingCount: verdict.governing.length,
        missedCount: verdict.missed === null ? null : verdict.missed.length,
        query: verdict.query,
        ...(reviewable === null
          ? {}
          : { codePathCount: codePaths.length, namedPathCount: codePaths.length - unnamed.length }),
        ...(untold.length === 0 ? {} : { untold: untold.map((entry) => entry.reason) }),
      },
    ].slice(-MAXIMUM_TURNS);
    // A session's newer turn replaces its own check, even when it missed nothing; other sessions'
    // unshown checks stay until their own next prompt or until they age out. A turn settled after a
    // later turn of its session was checked leaves that newer check.
    const kept = (previous?.pending ?? []).filter((entry) => Date.parse(entry.at) >= start);
    const newer = kept.some(
      (entry) => entry.session === input.session && Date.parse(entry.at) > Date.parse(input.at),
    );
    // A check recorded after the session's next prompt was prepared is not shown before this turn's
    // replaces it, so the paths it asked to name, and nothing names yet, are asked with this one.
    const waiting = kept.find((entry) => entry.session === input.session && entry.shownAt === null);
    const asked = waiting?.unnamed ?? [];
    const still = unnamedCodePaths(index, asked, [], await namedByEdits(asked)).unnamed;
    const toName = [...new Set([...unnamed, ...still])];
    const suggested = new Set([...nameIn, ...(still.length > 0 ? (waiting?.nameIn ?? []) : [])]);
    const pending = [
      ...kept.filter((entry) => newer || entry.session !== input.session),
      ...(newer || (missed.length === 0 && !noQuery && toName.length === 0)
        ? []
        : [
            {
              session: input.session,
              turnKey: input.turnKey,
              at: input.at,
              ...(missed.length === 0 && noQuery
                ? {
                    kind: "no_query" as const,
                    changed: verdict.namedChanges.slice(0, MAXIMUM_SHOWN_CHANGES),
                    missed: [],
                  }
                : {
                    kind: "missed" as const,
                    changed: verdict.governedChanges.slice(0, MAXIMUM_SHOWN_CHANGES),
                    missed: missed.slice(0, MAXIMUM_SHOWN_DOCUMENTS),
                  }),
              unnamed: toName.slice(0, MAXIMUM_SHOWN_CHANGES),
              nameIn: [...suggested].slice(0, MAXIMUM_SHOWN_CHANGES),
              shownAt: null,
            },
          ]),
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
  change: (
    state: TurnGovernanceState | null,
  ) => TurnGovernanceState | null | Promise<TurnGovernanceState | null>,
): Promise<void> {
  await withPrivateFileLock(resolve(root, PRIVATE_STATE_DIRECTORY, STATE), async () => {
    const next = await change(await readTurnGovernance(root));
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
  const sentences: string[] = [];
  if (pending.kind === "no_query")
    sentences.push(
      `an earlier turn of this session changed ${pending.changed.join(", ")}, which canon names, without a knowledge query. Run lervo knowledge query for the change before building on it.`,
    );
  else if (pending.missed.length > 0)
    sentences.push(
      `an earlier turn of this session changed ${pending.changed.join(", ")} without first reading the selected canon that names it: ${pending.missed.join(", ")}. Verify the change against these sources before building on it.`,
    );
  const unnamed = pending.unnamed ?? [];
  if (unnamed.length > 0) {
    const nameIn = pending.nameIn ?? [];
    sentences.push(
      `No canonical document names ${unnamed.join(", ")}, which an earlier turn of this session changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out${nameIn.length === 0 ? "" : `, such as ${nameIn.join(", ")}`}; a file no rule is about needs no name.`,
    );
  }
  return { session, pendingAt: pending.at, line: `Lervo check: ${sentences.join(" ")}` };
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
  /**
   * ADR-0862: the changed code paths of the turns that counted them, and those canon names; a path
   * changed in two turns counts twice. Without such a turn both stay absent, never zero.
   */
  codePathCount?: number;
  namedPathCount?: number;
  /** Turns with a checkout whose changes could not be told; absent when there is none. */
  untoldTurnCount?: number;
}

/** Counts only turns this check recorded; the ADR-0552 check's records count nothing. */
export function turnGovernanceSummary(
  state: TurnGovernanceState | null,
  now: Date,
): TurnGovernanceSummary | null {
  if (state === null) return null;
  const start = now.getTime() - WINDOW_MS;
  const turns = state.turns.filter(
    (turn) => Date.parse(turn.at) >= start && Date.parse(turn.at) <= now.getTime(),
  );
  const named = turns.filter((turn) => (turn.namedCount ?? 0) > 0);
  const counted = turns.filter(
    (turn) => turn.codePathCount !== undefined && turn.namedPathCount !== undefined,
  );
  const untold = turns.filter((turn) => (turn.untold ?? []).length > 0);
  const governed = named.filter((turn) => turn.governingCount > 0);
  const observed = governed.filter((turn) => turn.missedCount !== null);
  return {
    namedTurnCount: named.length,
    noQueryTurnCount: named.filter((turn) => turn.query === "none").length,
    queryUnknownTurnCount: named.filter((turn) => turn.query === "unknown").length,
    governedTurnCount: observed.length,
    missedTurnCount: observed.filter((turn) => (turn.missedCount ?? 0) > 0).length,
    missedUnknownTurnCount: governed.length - observed.length,
    ...(counted.length === 0
      ? {}
      : {
          codePathCount: counted.reduce((sum, turn) => sum + turn.codePathCount!, 0),
          namedPathCount: counted.reduce((sum, turn) => sum + turn.namedPathCount!, 0),
        }),
    ...(untold.length === 0 ? {} : { untoldTurnCount: untold.length }),
  };
}
