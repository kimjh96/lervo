import {
  knowledgeIntakeDisposition,
  loadKnowledgeIntakePolicy,
  nearestGoverningLevelFor,
  type GoverningIndex,
} from "@lervo/repository-knowledge";

import { codePathsNamedByEditedCanon } from "./turn-governance-edited-canon.js";
import {
  PrivateViewTooLargeError,
  readPrivateStateView,
  writePrivateStateView,
} from "./private-state-file.js";
import type { CheckoutChange, TurnChanges } from "./terminal-turn-changes.js";
import type { TurnFileSteps } from "./terminal-turn-reads.js";
import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import { updateTurnGovernance, type TurnGovernanceState } from "./turn-governance-record.js";
import { turnGovernanceVerdict } from "./turn-governance-verdict.js";

const INDEX = "governing-index.json";
/** Bounds both the index's reader and its writer. */
const MAXIMUM_INDEX_BYTES = 4 * 1024 * 1024;
const WINDOW_MS = 7 * 86_400_000;
const MAXIMUM_TURNS = 500;
const MAXIMUM_SHOWN_DOCUMENTS = 5;
const MAXIMUM_SHOWN_CHANGES = 3;
/** Provider sessions whose unshown check is kept; the oldest go first. */
const MAXIMUM_PENDING_SESSIONS = 64;

/** What stands in the index's place when the index is over its bound. */
interface GoverningIndexTooLarge {
  schemaVersion: 1;
  tooLarge: { bytes: number; maximumBytes: number };
}

/**
 * Keeps the index, or says how large it is when it is over its bound. The note then takes the
 * index's place, so the one before it, which no longer matches the documents, is not read as
 * current. Any other failure throws.
 */
export async function writeGoverningIndex(
  root: string,
  index: GoverningIndex,
): Promise<{ tooLargeBytes: number | null }> {
  try {
    await writePrivateStateView(root, INDEX, { schemaVersion: 1, ...index }, MAXIMUM_INDEX_BYTES);
    return { tooLargeBytes: null };
  } catch (error) {
    if (!(error instanceof PrivateViewTooLargeError)) throw error;
    const note: GoverningIndexTooLarge = {
      schemaVersion: 1,
      tooLarge: { bytes: error.bytes, maximumBytes: MAXIMUM_INDEX_BYTES },
    };
    await writePrivateStateView(root, INDEX, note, MAXIMUM_INDEX_BYTES);
    return { tooLargeBytes: error.bytes };
  }
}

/**
 * Whether the last write left its answer: the index, or the note that it is over this bound. The
 * same documents would give the same answer, so neither is made again until they change.
 */
export async function governingIndexSettled(root: string): Promise<boolean> {
  if ((await readGoverningIndex(root)) !== null) return true;
  const value = (await readPrivateStateView(
    root,
    INDEX,
    MAXIMUM_INDEX_BYTES,
  )) as Partial<GoverningIndexTooLarge> | null;
  return value?.schemaVersion === 1 && value.tooLarge?.maximumBytes === MAXIMUM_INDEX_BYTES;
}

/** The index, or null when there is none to judge by: absent, not readable, or over its bound. */
export async function readGoverningIndex(root: string): Promise<GoverningIndex | null> {
  const value = (await readPrivateStateView(root, INDEX, MAXIMUM_INDEX_BYTES)) as
    (GoverningIndex & { schemaVersion?: unknown }) | null;
  return value?.schemaVersion === 1 &&
    Array.isArray(value.documents) &&
    value.entries !== null &&
    typeof value.entries === "object"
    ? value
    : null;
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
