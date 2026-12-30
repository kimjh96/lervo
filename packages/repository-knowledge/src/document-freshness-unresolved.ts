import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { documentStillUnlinkedNotice, splitByUnlinkedNotice } from "./document-freshness-notice.js";
import {
  DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS,
  documentFreshnessEntryQueued,
  openDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspectDocument,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  readDocumentFreshnessSuspicionStore,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import {
  documentFreshnessSuspicionActionable,
  type DocumentFreshnessSuspicionEvidence,
} from "./document-freshness-suspicion.js";
import {
  documentsNamedUnlinked,
  linkedSinceNamed,
  withoutLinked,
  withUnlinkedTold,
} from "./document-unlinked-turn-end.js";
import { sha256 } from "./integrity.js";

/**
 * ADR-0716 sections 4 and 6: what a turn leaves open. The second `Stop` settles the turn's open
 * entries, and the session's next turn is told which of them are still suspect and how the turn
 * end found the summary set changed.
 */

/** At most this many still-suspect documents reach a turn; the rest are counted. */
export const MAXIMUM_STILL_SUSPECT_LINES = 3;

/** `sha256` of a document's bytes in the checkout, or null when it cannot be read. */
export function documentFreshnessCurrentHash(root: string, path: string): string | null {
  try {
    return sha256(readFileSync(resolve(root, path)));
  } catch {
    return null;
  }
}

/** True when the document's bytes moved since the turn end recorded it as suspect. */
function changedSinceSuspected(root: string, document: DocumentFreshnessSuspectDocument): boolean {
  return (
    document.suspectedHash !== undefined &&
    document.suspectedHash !== documentFreshnessCurrentHash(root, document.documentPath)
  );
}

/** Finds the checkout a set was recorded in by its digest; null when it is gone. */
type CheckoutRootOf = (checkoutDigest: string) => Promise<string | null>;

/**
 * The checkout each set's documents are read in: its own, since a turn that moved to another
 * worktree leaves one set in each. Without a finder every set is read in `root`.
 */
async function rootsOfSets<Root extends string | undefined>(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  root: Root,
  checkoutRoot: CheckoutRootOf | undefined,
): Promise<(set: DocumentFreshnessSuspicionSetV1) => string | null | Root> {
  const found = new Map<string, string | null>();
  if (checkoutRoot !== undefined)
    for (const { checkoutDigest } of sets)
      if (checkoutDigest !== undefined && !found.has(checkoutDigest))
        found.set(checkoutDigest, await checkoutRoot(checkoutDigest));
  return ({ checkoutDigest }) => {
    const own = checkoutDigest === undefined ? undefined : found.get(checkoutDigest);
    return own === undefined ? root : own;
  };
}

/** The sets of the session's newest turn end: one for each checkout the turn changed. */
export function newestTurnEnd(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  sessionDigest: string,
): DocumentFreshnessSuspicionSetV1[] {
  const ofSession = sets.filter(
    (set) => set.enforcementPoint === "turn_end" && set.sessionDigest === sessionDigest,
  );
  const newest = ofSession.reduce(
    (latest, { occurredAt }) => (occurredAt > latest ? occurredAt : latest),
    "",
  );
  return ofSession.filter((set) => set.occurredAt === newest);
}

/**
 * ADR-0716 section 4: the second `Stop` lets the turn end. Each open entry of the session's newest
 * turn end becomes `updated` when the agent changed the document after the first `Stop`, else
 * `unresolved`, bound to its work, waiting for that work's next turn for 24 hours before the queue
 * takes it. Returns how many became `unresolved`.
 */
export async function settleDocumentFreshnessTurnEndUnresolved(input: {
  stateRoot: string;
  /** The checkout whose bytes tell an update; without it every open entry becomes unresolved. */
  root?: string;
  checkoutRoot?: CheckoutRootOf;
  sessionDigest: string;
  workId: string | null;
  now: Date;
  /** `performance.now()` after which the look at the documents named as unlinked stops. */
  deadlineAt?: number;
}): Promise<number> {
  let unresolved = 0;
  const occurredAt = input.now.toISOString();
  const settle = (
    document: DocumentFreshnessSuspectDocument,
    root: string | null | undefined,
  ): DocumentFreshnessSuspectDocument => {
    if (document.settlement !== null || !documentFreshnessSuspicionActionable(document))
      return document;
    if (typeof root === "string" && changedSinceSuspected(root, document))
      return {
        ...document,
        settlement: {
          settlement: "updated",
          documentHash: documentFreshnessCurrentHash(root, document.documentPath),
          occurredAt,
        },
      };
    unresolved += 1;
    return {
      ...document,
      settlement: { settlement: "unresolved", documentHash: null, occurredAt },
    };
  };
  const ended = newestTurnEnd(
    await readDocumentFreshnessSuspicionSets(input.stateRoot),
    input.sessionDigest,
  );
  if (ended.length === 0) return 0;
  const rootOf = await rootsOfSets(ended, input.root, input.checkoutRoot);
  const linked = new Map<string, ReadonlySet<string>>();
  for (const set of ended) {
    const root = rootOf(set);
    if (typeof root === "string")
      linked.set(
        set.suspicionSetId,
        await linkedSinceNamed(root, set, { now: input.now, deadlineAt: input.deadlineAt }),
      );
  }
  const endedIds = new Set(ended.map((set) => set.suspicionSetId));
  await updateDocumentFreshnessSuspicionSets(input.stateRoot, input.now, (sets) =>
    sets.map((set) =>
      endedIds.has(set.suspicionSetId)
        ? {
            ...withoutLinked(set, linked.get(set.suspicionSetId) ?? new Set()),
            workId: set.workId ?? input.workId,
            documents: set.documents.map((document) => settle(document, rootOf(set))),
          }
        : set,
    ),
  );
  return unresolved;
}

/** The short reason a still-suspect line gives: what the document names that changed. */
function stillSuspectReason(reason: DocumentFreshnessSuspicionEvidence): string {
  const target = reason.target.slice(reason.target.indexOf(":") + 1);
  switch (reason.reason) {
    case "linked_document_suspect":
    case "linked_summary_changed":
      return `links ${target}`;
    case "superseded_in_part":
      return `superseded in part by ${target}`;
    case "amended":
      return `amended by ${target}`;
    default:
      return `names ${target}`;
  }
}

/**
 * The summary-set changes the session's newest turn end reported without blocking, while it is
 * younger than the grace period: of each checkout the turn changed, and once where they are the
 * same. A later turn end with a change records newer sets and so ends them.
 */
function summaryChangeLine(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  { sessionDigest, now }: { sessionDigest: string; now: Date },
): string | null {
  const notices = newestTurnEnd(sets, sessionDigest).flatMap(({ summaryNotice, occurredAt }) =>
    summaryNotice !== undefined &&
    now.getTime() - Date.parse(occurredAt) < DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS
      ? [summaryNotice]
      : [],
  );
  return notices.length === 0 ? null : [...new Set(notices)].join("\n");
}

/** ADR-1088: the line of the documents a turn left unlinked, and those of each set it lists. */
export interface DocumentUnlinkedLine {
  line: string;
  listed: Array<{ suspicionSetId: string; paths: string[] }>;
}

/**
 * What the session's newest turn end left unlinked, for its next turn: none once a turn was told, or
 * after the grace period. Those no turn was told of come first, since the line lists only so many. A
 * checkout that is gone leaves nothing to link.
 */
async function unlinkedLine(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  input: { root: string; checkoutRoot?: CheckoutRootOf; sessionDigest: string; now: Date },
): Promise<DocumentUnlinkedLine | null> {
  const left = newestTurnEnd(sets, input.sessionDigest).filter(
    (set) =>
      set.unlinkedToldAt === undefined &&
      documentsNamedUnlinked(set).length > 0 &&
      input.now.getTime() - Date.parse(set.occurredAt) <
        DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS,
  );
  if (left.length === 0) return null;
  const rootOf = await rootsOfSets(left, input.root, input.checkoutRoot);
  const found = left.filter((set) => rootOf(set) !== null);
  const documentsOf = (kind: "unlinkedUntoldDocuments" | "unlinkedDocuments") =>
    found.flatMap((set) => {
      const root = rootOf(set);
      const elsewhere = root === input.root ? null : root;
      return (set[kind] ?? []).map((path) => ({ path, elsewhere, set }));
    });
  const documents = [
    ...documentsOf("unlinkedUntoldDocuments"),
    ...documentsOf("unlinkedDocuments"),
  ];
  const line = documentStillUnlinkedNotice(documents);
  if (line === null) return null;
  const { listed } = splitByUnlinkedNotice(documents);
  return {
    line,
    listed: found.map((set) => ({
      suspicionSetId: set.suspicionSetId,
      paths: listed.filter((document) => document.set === set).map(({ path }) => path),
    })),
  };
}

/** Marks the sets of a delivered {@link DocumentUnlinkedLine}, so no later prompt repeats it. */
export async function markDocumentUnlinkedTold(
  stateRoot: string,
  listed: DocumentUnlinkedLine["listed"],
  now: Date,
): Promise<void> {
  const told = new Map(listed.map(({ suspicionSetId, paths }) => [suspicionSetId, new Set(paths)]));
  await updateDocumentFreshnessSuspicionSets(stateRoot, now, (sets) =>
    sets.map((set) => {
      const paths = told.get(set.suspicionSetId);
      return paths === undefined ? set : withUnlinkedTold(set, paths, now);
    }),
  );
}

/** What a session's next turn is told of its earlier ones. */
export interface DocumentFreshnessTurnDelta {
  /** The summary-set changes the newest turn end reported without blocking. */
  summary: string | null;
  /** The documents still suspect. */
  lines: string[];
  /** The documents the newest turn end left unlinked; told once. */
  unlinked: DocumentUnlinkedLine | null;
}

/**
 * ADR-0716 section 6: the next turn's delta after a turn end. For a turn that ended with open
 * suspicions it lists the session's `unresolved` turn-end entries no later set decided and whose
 * document has not changed since, such as "README.md is still suspect (links
 * docs/architecture/system.md)"; once the queue takes an entry, it is the freshness stage's, and
 * its line drops. The summary-set change the turn end reported without blocking and the documents it
 * left unlinked come apart, because only the session's newest turn end holds them. A store that
 * cannot be read throws, so that what it holds is unknown and not none.
 */
export async function documentFreshnessTurnDelta(input: {
  stateRoot: string;
  root: string;
  checkoutRoot?: CheckoutRootOf;
  sessionDigest: string;
  now: Date;
}): Promise<DocumentFreshnessTurnDelta> {
  const { sets, unreadable } = await readDocumentFreshnessSuspicionStore(input.stateRoot);
  if (unreadable !== null) throw new Error(`the suspicion sets cannot be read: ${unreadable}`);
  const ofSession = new Map(
    sets
      .filter(
        (set) => set.enforcementPoint === "turn_end" && set.sessionDigest === input.sessionDigest,
      )
      .map((set) => [set.suspicionSetId, set]),
  );
  const waiting = openDocumentFreshnessSuspicions(sets).flatMap(({ suspicionSetId, document }) => {
    const set = ofSession.get(suspicionSetId);
    return set !== undefined &&
      document.settlement?.settlement === "unresolved" &&
      // Past the grace period the queue holds it, by the same rule the queue reads.
      !documentFreshnessEntryQueued(set, document, input.now)
      ? [{ set, document }]
      : [];
  });
  const rootOf = await rootsOfSets(
    waiting.map(({ set }) => set),
    input.root,
    input.checkoutRoot,
  );
  // A checkout that is gone leaves nothing to update; the queue takes its entries.
  const still = waiting.flatMap(({ set, document }) => {
    const root = rootOf(set);
    return root === null || changedSinceSuspected(root, document) ? [] : [{ root, document }];
  });
  const lines: string[] = [];
  for (const { root, document } of still.slice(0, MAXIMUM_STILL_SUSPECT_LINES)) {
    const reason =
      document.reasons.find((item) => item.reason !== "target_amended") ?? document.reasons[0]!;
    const elsewhere = root === input.root ? "" : ` --root ${root}`;
    lines.push(
      `Lervo: ${document.documentPath} is still suspect (${stillSuspectReason(reason)}); update it in this work or run lervo knowledge freshness confirm ${document.documentPath}${elsewhere}.`,
    );
  }
  const more = still.length - MAXIMUM_STILL_SUSPECT_LINES;
  if (more > 0)
    lines.push(
      `Lervo: ${more} more document${more === 1 ? " is" : "s are"} still suspect; see lervo knowledge freshness suspects.`,
    );
  return {
    summary: summaryChangeLine(sets, input),
    lines,
    unlinked: await unlinkedLine(sets, input),
  };
}
