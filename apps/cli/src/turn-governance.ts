import { resolve } from "node:path";

import {
  governingDocumentsFor,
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

const INDEX = "governing-index.json";
const STATE = "turn-governance.json";
const WINDOW_MS = 7 * 86_400_000;
const MAXIMUM_TURNS = 500;
const MAXIMUM_SHOWN_DOCUMENTS = 5;
const MAXIMUM_SHOWN_CHANGES = 3;
/** Provider sessions whose unshown check is kept; the oldest go first. */
const MAXIMUM_PENDING_SESSIONS = 64;

/** One repository-changing turn: how many changed paths canon governs, and what it missed. */
export interface TurnGovernanceRecord {
  /** The prepared context event of the turn; a retried Stop for it records nothing new. */
  turnKey?: string;
  at: string;
  changedCount: number;
  governingCount: number;
  missedCount: number;
  /** ADR-0862: changed code paths, and those a canonical document names; absent before it. */
  codePathCount?: number;
  namedPathCount?: number;
}

/** A provider session's newest turn's misses, until that session's next owner turn shows them. */
interface PendingTurnGovernance {
  /** The provider session whose Stop recorded it; only that session's next prompt shows it. */
  session: string;
  turnKey: string;
  at: string;
  changed: string[];
  missed: string[];
  /** ADR-0862: changed code paths no canonical document names, and where to name them. */
  unnamed?: string[];
  nameIn?: string[];
  shownAt: string | null;
}

export interface TurnGovernanceState {
  schemaVersion: 2;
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
  if (value.schemaVersion === 2 && Array.isArray(value.pending))
    return { schemaVersion: 2, turns, pending: value.pending as PendingTurnGovernance[] };
  // Version 1 kept one pending check without its session, so no session can claim it; its turns
  // still count toward the summary.
  return value.schemaVersion === 1 ? { schemaVersion: 2, turns, pending: [] } : null;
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
 * ADR-0552: at Stop, canonical documents that name a changed path but that the turn neither
 * selected nor edited are misses. ADR-0862: changed code paths no canonical document names are
 * counted and shown with the misses. A missing index records nothing, so absence never reads as
 * zero.
 */
export async function recordTurnGovernance(input: {
  root: string;
  /** The provider session of the turn; its next prompt, and only that, is shown the misses. */
  session: string;
  turnKey: string;
  changedPaths: readonly string[];
  selectedPaths: readonly string[];
  at: string;
  /** The checkout the turn wrote, whose changed documents may name paths the index cannot yet. */
  checkoutRoot?: string;
}): Promise<void> {
  if (input.changedPaths.length === 0) return;
  const index = await readGoverningIndex(input.root);
  if (index === null) return;
  const changed = new Set(input.changedPaths);
  const consulted = new Set([...input.selectedPaths, ...input.changedPaths]);
  const governing = new Set<string>();
  const governedChanges: string[] = [];
  for (const path of input.changedPaths) {
    if (/\.mdx?$/iu.test(path)) continue;
    const documents = governingDocumentsFor(index, path);
    if (documents.length > 0) governedChanges.push(path);
    for (const document of documents) governing.add(document);
  }
  const missed = [...governing].filter((document) => !consulted.has(document)).sort();
  // ADR-0862: a path the knowledge intake policy treats as generated, such as a release intent,
  // carries no rule of its own, so no canon is asked to name it. A policy that cannot be read
  // leaves the turn's code counts unknown rather than counting every path.
  const intake = await loadKnowledgeIntakePolicy(input.checkoutRoot ?? input.root).catch(
    () => null,
  );
  const codePaths =
    intake === null
      ? []
      : [...changed].filter(
          (path) =>
            !/\.mdx?$/iu.test(path) && knowledgeIntakeDisposition(path, intake) === "reviewable",
        );
  const namedInTurn =
    input.checkoutRoot === undefined
      ? new Set<string>()
      : await codePathsNamedByEditedCanon({
          checkoutRoot: input.checkoutRoot,
          changedPaths: input.changedPaths,
          codePaths,
        });
  const { unnamed, nameIn } = unnamedCodePaths(index, codePaths, input.selectedPaths, namedInTurn);
  await updateTurnGovernance(input.root, (previous) => {
    // A retried Stop may have lost its turn selection, so only the first record of a turn counts.
    if (previous?.turns.some((turn) => turn.turnKey === input.turnKey)) return null;
    const start = Date.parse(input.at) - WINDOW_MS;
    const turns = [
      ...(previous?.turns ?? []).filter((turn) => Date.parse(turn.at) >= start),
      {
        turnKey: input.turnKey,
        at: input.at,
        changedCount: changed.size,
        governingCount: governing.size,
        missedCount: missed.length,
        ...(intake === null
          ? {}
          : { codePathCount: codePaths.length, namedPathCount: codePaths.length - unnamed.length }),
      },
    ].slice(-MAXIMUM_TURNS);
    // A session's newer turn replaces its own check, even when it missed nothing; other sessions'
    // unshown checks stay until their own next prompt or until they age out.
    const pending = [
      ...(previous?.pending ?? []).filter(
        (entry) => entry.session !== input.session && Date.parse(entry.at) >= start,
      ),
      ...(missed.length === 0 && unnamed.length === 0
        ? []
        : [
            {
              session: input.session,
              turnKey: input.turnKey,
              at: input.at,
              changed: governedChanges.slice(0, MAXIMUM_SHOWN_CHANGES),
              missed: missed.slice(0, MAXIMUM_SHOWN_DOCUMENTS),
              unnamed: unnamed.slice(0, MAXIMUM_SHOWN_CHANGES),
              nameIn: nameIn.slice(0, MAXIMUM_SHOWN_CHANGES),
              shownAt: null,
            },
          ]),
    ]
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
      .slice(-MAXIMUM_PENDING_SESSIONS);
    return { schemaVersion: 2, turns, pending };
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
  const sentences: string[] = [];
  if (pending.missed.length > 0)
    sentences.push(
      `this session's last turn changed ${pending.changed.join(", ")} without consulting the canon that names it: ${pending.missed.join(", ")}. Verify the change against these sources before building on it.`,
    );
  const unnamed = pending.unnamed ?? [];
  if (unnamed.length > 0) {
    const nameIn = pending.nameIn ?? [];
    sentences.push(
      `No canonical document names ${unnamed.join(", ")}, which this session's last turn changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out${nameIn.length === 0 ? "" : `, such as ${nameIn.join(", ")}`}; a file no rule is about needs no name.`,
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

/**
 * Seven-day turns whose changes canon governs, and the share that missed governing documents.
 * ADR-0862: the changed code paths of the turns that counted them, and those canon names; a path
 * changed in two turns counts twice. Without such a turn both stay absent, never zero.
 */
export function turnGovernanceSummary(
  state: TurnGovernanceState | null,
  now: Date,
): {
  governedTurnCount: number;
  missedTurnCount: number;
  codePathCount?: number;
  namedPathCount?: number;
} | null {
  if (state === null) return null;
  const start = now.getTime() - WINDOW_MS;
  const turns = state.turns.filter(
    (turn) => Date.parse(turn.at) >= start && Date.parse(turn.at) <= now.getTime(),
  );
  const governed = turns.filter((turn) => turn.governingCount > 0);
  const counted = turns.filter(
    (turn) => turn.codePathCount !== undefined && turn.namedPathCount !== undefined,
  );
  return {
    governedTurnCount: governed.length,
    missedTurnCount: governed.filter((turn) => turn.missedCount > 0).length,
    ...(counted.length === 0
      ? {}
      : {
          codePathCount: counted.reduce((sum, turn) => sum + turn.codePathCount!, 0),
          namedPathCount: counted.reduce((sum, turn) => sum + turn.namedPathCount!, 0),
        }),
  };
}
