import {
  decisionTaxonomyPath,
  compileKnowledgeIntakeDisposition,
  loadKnowledgeIntakePolicy,
  nearestGoverningLevelFor,
  REPOSITORY_KNOWLEDGE_POLICY_PATH,
  type GoverningIndex,
} from "@lervo/repository-knowledge";

import {
  codePathsNamedByEditedCanon,
  type CodePathsUnknownReason,
} from "./turn-governance-edited-canon.js";
import {
  PrivateViewTooLargeError,
  readPrivateStateView,
  writePrivateStateView,
} from "./private-state-file.js";
import type { CheckoutChange, TurnChanges } from "./terminal-turn-changes.js";
import type { TurnFileSteps } from "./terminal-turn-reads.js";
import type { TurnQueryRuns } from "./knowledge-query-answered.js";
import { updateTurnGovernance, type TurnGovernanceState } from "./turn-governance-record.js";
import { countTurn, TURN_GOVERNANCE_WINDOW_MS } from "./turn-governance-tally.js";
import { turnGovernanceVerdict } from "./turn-governance-verdict.js";

const INDEX = "governing-index.json";
/** Bounds both the index's reader and its writer. */
const MAXIMUM_INDEX_BYTES = 4 * 1024 * 1024;
const MAXIMUM_SHOWN_DOCUMENTS = 5;
const MAXIMUM_SHOWN_CHANGES = 3;
/** Provider sessions whose unshown check is kept; the oldest go first. */
const MAXIMUM_PENDING_SESSIONS = 64;

/** The file each reason names, for the agent that can correct it. */
const UNREADABLE_FILE: Record<CodePathsUnknownReason, string> = {
  document_layout_unreadable: decisionTaxonomyPath,
  knowledge_policy_unreadable: REPOSITORY_KNOWLEDGE_POLICY_PATH,
};

/** What the next owner turn of a session is told of its unshown check. */
const PENDING_CHECK_TEXT = {
  noQuery: (changed: readonly string[]) =>
    `an earlier turn of this session changed ${changed.join(", ")}, which canon names, without a knowledge query. Run lervo knowledge query for the change before building on it.`,
  missed: (changed: readonly string[], missed: readonly string[]) =>
    `an earlier turn of this session changed ${changed.join(", ")} without first reading the selected canon that names it: ${missed.join(", ")}. Verify the change against these sources before building on it.`,
  unnamed: (unnamed: readonly string[], nameIn: readonly string[]) =>
    `No governing document names ${unnamed.join(", ")}, which an earlier turn of this session changed. Name each as its full repository path in inline code or a link, in the canonical document whose rule it carries out${nameIn.length === 0 ? "" : `, such as ${nameIn.join(", ")}`}; a file no rule is about needs no name.`,
  unjudged: (reason: CodePathsUnknownReason) =>
    `${reason}: Lervo could not check whether canon names the code an earlier turn of this session changed. Correct ${UNREADABLE_FILE[reason]} in that checkout; Lervo checks the next turn that changes code there.`,
  line: (sentences: readonly string[]) => `Lervo check: ${sentences.join(" ")}`,
};

/** What stands in the index's place when the index is over its bound. */
interface GoverningIndexTooLarge {
  schemaVersion: 1;
  inputDigest?: string | undefined;
  tooLarge: { bytes: number; maximumBytes: number };
}

/**
 * Keeps the index, or says how large it is when it is over its bound. The note then takes the
 * index's place, so the one before it, which no longer matches the documents, is not read as
 * current. Any other failure throws. Either names `inputDigest`, the documents it was made from; one
 * that names none is made again at the next look.
 */
export async function writeGoverningIndex(
  root: string,
  index: GoverningIndex,
  inputDigest?: string,
): Promise<{ tooLargeBytes: number | null }> {
  try {
    const view = { schemaVersion: 1, inputDigest, ...index };
    await writePrivateStateView(root, INDEX, view, MAXIMUM_INDEX_BYTES);
    return { tooLargeBytes: null };
  } catch (error) {
    if (!(error instanceof PrivateViewTooLargeError)) throw error;
    const note: GoverningIndexTooLarge = {
      schemaVersion: 1,
      inputDigest,
      tooLarge: { bytes: error.bytes, maximumBytes: MAXIMUM_INDEX_BYTES },
    };
    await writePrivateStateView(root, INDEX, note, MAXIMUM_INDEX_BYTES);
    return { tooLargeBytes: error.bytes };
  }
}

/**
 * Whether the stored answer, the index or the note that it is over this bound, was made from the
 * documents `inputDigest` names. The same documents would give the same answer, so it is not made
 * again until they change. The link web's summary is another file, so it cannot vouch for this one:
 * a save of only one of the two leaves them naming different documents.
 */
export async function governingIndexSettled(root: string, inputDigest: string): Promise<boolean> {
  const value = (await readPrivateStateView(root, INDEX, MAXIMUM_INDEX_BYTES)) as
    (Partial<GoverningIndex> & Partial<GoverningIndexTooLarge>) | null;
  if (value?.inputDigest !== inputDigest) return false;
  return isGoverningIndex(value) || isCurrentNote(value);
}

/** The index, or null when there is none to judge by: absent, not readable, or over its bound. */
export async function readGoverningIndex(root: string): Promise<GoverningIndex | null> {
  const value = await readPrivateStateView(root, INDEX, MAXIMUM_INDEX_BYTES);
  return isGoverningIndex(value) ? value : null;
}

function isGoverningIndex(value: unknown): value is GoverningIndex {
  const index = value as (Partial<GoverningIndex> & { schemaVersion?: unknown }) | null;
  return (
    index?.schemaVersion === 1 &&
    Array.isArray(index.documents) &&
    index.entries !== null &&
    typeof index.entries === "object"
  );
}

/** A note about another bound says nothing of this one. */
function isCurrentNote(value: Partial<GoverningIndexTooLarge>): boolean {
  return value.schemaVersion === 1 && value.tooLarge?.maximumBytes === MAXIMUM_INDEX_BYTES;
}

/**
 * ADR-0862: the changed code paths no governing document names, in the index or in a document the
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
 * asked to name it. A policy that cannot be read leaves them unknown with its reason, rather than every
 * path or none.
 */
async function reviewableCodePaths(
  told: readonly CheckoutChange[],
): Promise<{ paths: string[]; unknown: CodePathsUnknownReason | null }> {
  const paths = new Set<string>();
  for (const change of told) {
    const intake = await loadKnowledgeIntakePolicy(change.checkout).catch(() => null);
    if (intake === null) return { paths: [], unknown: "knowledge_policy_unreadable" };
    const disposition = compileKnowledgeIntakeDisposition(intake);
    for (const path of change.paths)
      if (!/\.mdx?$/iu.test(path) && disposition(path) === "reviewable") paths.add(path);
  }
  return { paths: [...paths], unknown: null };
}

/** The given code paths the documents the turn wrote name, over all its checkouts. */
async function namedByEdits(
  told: readonly CheckoutChange[],
  codePaths: readonly string[],
): Promise<{ named: ReadonlySet<string>; unknown: CodePathsUnknownReason | null }> {
  const each = await Promise.all(
    told.map((change) =>
      codePathsNamedByEditedCanon({
        checkoutRoot: change.checkout,
        changedPaths: change.paths,
        codePaths,
      }),
    ),
  );
  // One checkout whose documents cannot be judged leaves the names of the turn unknown.
  const unknown = each.find((names) => names.unknown !== null)?.unknown ?? null;
  return { named: new Set(each.flatMap((names) => [...(names.named ?? [])])), unknown };
}

/**
 * As a turn ends, at its Stop or when it is settled without one, the turn's check over the canon it
 * selected (ADR-0852, section 5; ADR-0552 before it).
 * ADR-0862: changed code paths no governing document names are counted and shown with it. A missing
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
  const edits = await namedByEdits(told, reviewable.paths);
  const unjudged = reviewable.unknown ?? edits.unknown;
  // Paths that cannot be judged are neither counted nor asked for; the turn keeps the reason.
  const codePaths = unjudged === null ? reviewable.paths : [];
  const { unnamed, nameIn } = unnamedCodePaths(index, codePaths, input.selectedPaths, edits.named);
  await updateTurnGovernance(input.root, async (previous) => {
    // A retried Stop may have lost its turn selection, so only the first record of a turn counts.
    if (previous?.turns.some((turn) => turn.turnKey === input.turnKey)) return null;
    const counts = countTurn(previous, {
      turnKey: input.turnKey,
      at: input.at,
      changedCount: changedPaths.length,
      namedCount: verdict.namedChanges.length,
      governingCount: verdict.governing.length,
      missedCount: verdict.missed === null ? null : verdict.missed.length,
      query: verdict.query,
      ...(unjudged !== null
        ? { codePathsUnknown: unjudged }
        : told.length === 0
          ? {}
          : { codePathCount: codePaths.length, namedPathCount: codePaths.length - unnamed.length }),
      ...(untold.length === 0 ? {} : { untold: untold.map((entry) => entry.reason) }),
    });
    const start = Date.parse(input.at) - TURN_GOVERNANCE_WINDOW_MS;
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
    // Names that cannot be told leave the paths asked, never answered.
    const since = await namedByEdits(told, asked);
    const answered = since.unknown === null ? since.named : new Set<string>();
    const still = unnamedCodePaths(index, asked, [], answered).unnamed;
    const toName = [...new Set([...unnamed, ...still])];
    const suggested = new Set([...nameIn, ...(still.length > 0 ? (waiting?.nameIn ?? []) : [])]);
    const pending = [
      ...kept.filter((entry) => newer || entry.session !== input.session),
      ...(newer || (missed.length === 0 && !noQuery && toName.length === 0 && unjudged === null)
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
              ...(unjudged === null ? {} : { unjudged }),
              shownAt: null,
            },
          ]),
    ]
      .sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
      .slice(-MAXIMUM_PENDING_SESSIONS);
    return { schemaVersion: 3, ...counts, pending };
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
  if (pending.kind === "no_query") sentences.push(PENDING_CHECK_TEXT.noQuery(pending.changed));
  else if (pending.missed.length > 0)
    sentences.push(PENDING_CHECK_TEXT.missed(pending.changed, pending.missed));
  const unnamed = pending.unnamed ?? [];
  if (unnamed.length > 0) sentences.push(PENDING_CHECK_TEXT.unnamed(unnamed, pending.nameIn ?? []));
  if (pending.unjudged !== undefined) sentences.push(PENDING_CHECK_TEXT.unjudged(pending.unjudged));
  return { session, pendingAt: pending.at, line: PENDING_CHECK_TEXT.line(sentences) };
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
