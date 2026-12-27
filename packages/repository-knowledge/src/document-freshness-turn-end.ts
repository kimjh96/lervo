import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessCurrentHash } from "./document-freshness-unresolved.js";
import {
  documentFreshnessNotice,
  documentFreshnessUncheckedNotice,
} from "./document-freshness-notice.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { gitDocumentLifecyclePort } from "./document-lifecycle-git.js";
import { previousHeaderExtractions } from "./document-freshness-previous-headers.js";
import {
  documentFreshnessAreas,
  documentFreshnessSummarySet,
  documentFreshnessSummarySetChange,
} from "./document-freshness-summary-set.js";
import {
  MAXIMUM_SUSPECT_DOCUMENTS,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  MAXIMUM_CHECKED_COMMITS,
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import {
  recordDocumentFreshnessUncheckedChange,
  type DocumentFreshnessUncheckedChange,
} from "./document-freshness-unchecked-store.js";
import {
  clearMissesOfCheckedCommits,
  type DocumentFreshnessCommitStart,
} from "./document-freshness-commit-misses.js";
import {
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb, refreshRelationWeb } from "./relation-web-refresh.js";
import type { RelationWeb, RelationWebDocuments } from "./relation-web.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

/** What one turn changed, as its checkout records it. */
export interface DocumentFreshnessTurnChange {
  /** The commit the checkout was on when the turn was prepared. */
  baseRevision: string;
  /** HEAD at the turn end, or null when the checkout has no commit. */
  headRevision: string | null;
  /** Every path the turn wrote, committed or not; a merge of other work adds none. */
  authoredPaths: readonly string[];
  /** The commits the turn created. */
  createdCommits: readonly string[];
  /**
   * Where HEAD was before each commit the checkout made during the turn, those on other branches
   * included, so a commit gate's miss is matched to the commit that followed it.
   */
  commitStarts: readonly DocumentFreshnessCommitStart[];
}

export type DocumentFreshnessTurnEnd =
  | {
      status: "checked";
      /** The suspicions still open: not updated in the turn and not confirmed at these bytes. */
      suspicions: DocumentFreshnessSuspicion[];
      /** The notice for actionable suspicions, with any summary-set change; null when none. */
      blockReason: string | null;
      /** Documents the turn moved into or out of the summary set, or null. */
      summaryNotice: string | null;
      suspicionSetId: string | null;
    }
  | {
      status: "unchecked";
      reasonCode: DocumentFreshnessUncheckedChange["reasonCode"];
      notice: string;
    };

const SUBJECT = "this turn";

/** `sha256` of a turn's revisions and authored paths, the `changeDigest` of its sets. */
export function documentFreshnessTurnChangeDigest(change: DocumentFreshnessTurnChange): string {
  return sha256(
    canonicalJson({
      base: change.baseRevision,
      head: change.headRevision,
      authored: [...change.authoredPaths].sort(),
    }),
  );
}

/**
 * Documents an agent confirmed during this turn at their current bytes. A confirmation settles the
 * change it answered; a later turn's change asks again, and only pointer edges quiet an edge.
 */
function confirmedThisTurn(
  root: string,
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  turnStartedAt: Date,
): Set<string> {
  const confirmed = new Set<string>();
  for (const set of sets)
    for (const document of set.documents)
      if (
        document.settlement?.settlement === "confirmed" &&
        Date.parse(document.settlement.occurredAt) >= turnStartedAt.getTime() &&
        document.settlement.documentHash ===
          documentFreshnessCurrentHash(root, document.documentPath)
      )
        confirmed.add(document.documentPath);
  return confirmed;
}

/**
 * ADR-0716 section 6: each document the change moved into or out of the summary set, such as
 * "README.md leaves the summary set (3 areas, needs 4)". Null when the set did not change or the
 * web before the turn is unknown.
 */
function summaryNotice(
  before: RelationWebDocuments | null,
  after: RelationWeb,
  living: (web: RelationWebDocuments) => (path: string) => boolean,
  minimumAreas: number,
): string | null {
  if (before === null) return null;
  const change = documentFreshnessSummarySetChange({
    before: documentFreshnessSummarySet({ web: before, living: living(before), minimumAreas }),
    after: documentFreshnessSummarySet({ web: after, living: living(after), minimumAreas }),
    areasAfter: (path) => documentFreshnessAreas(after, path, living(after)),
  });
  const lines = [
    ...change.added.map(
      (item) => `${item.documentPath} enters the summary set (${item.areas} areas)`,
    ),
    ...change.removed.map(
      (item) =>
        `${item.documentPath} leaves the summary set (${item.areas} areas, needs ${minimumAreas})`,
    ),
  ];
  return lines.length === 0 ? null : lines.map((line) => `Lervo: ${line}.`).join("\n");
}

async function webForTurn(
  root: string,
  record: boolean,
  now: Date,
  deadlineAt: number | undefined,
): Promise<{ web: RelationWeb; previous: RelationWebDocuments | null } | null> {
  if (!record) {
    try {
      return { web: await readCurrentRelationWeb(root), previous: null };
    } catch {
      return null;
    }
  }
  const refresh = await refreshRelationWeb(root, { commands: "stored", now, deadlineAt });
  return refresh.status === "current" ? { web: refresh.web, previous: refresh.previous } : null;
}

/** The steps of a turn-end check, in order; a miss names the one that ran past the bound. */
type TurnEndStep =
  "before_check" | "relation_web" | "policy" | "headers" | "suspicion_sets" | "judgment" | "record";

type TurnEndLookup =
  | { reasonCode: "relation_web_stale" }
  | {
      suspicions: DocumentFreshnessSuspicion[];
      blockReason: string | null;
      summary: string | null;
      authored: ReadonlySet<string>;
    };

/**
 * The suspicions the turn's authored paths raise, without recording anything. Past `deadlineAt`,
 * `enter` stops it before its next step with `WorkDeadlineExceededError`, so an abandoned turn end neither
 * writes the web nor keeps reading the checkout.
 */
async function lookUpTurnEnd(
  input: Pick<
    Parameters<typeof checkDocumentFreshnessAtTurnEnd>[0],
    "root" | "stateRoot" | "change" | "turnStartedAt" | "now" | "record"
  >,
  deadlineAt: number | undefined,
  enter: (step: TurnEndStep) => void,
): Promise<TurnEndLookup> {
  const { change } = input;
  enter("relation_web");
  const webs = await webForTurn(input.root, input.record, input.now, deadlineAt);
  if (webs === null) return { reasonCode: "relation_web_stale" };
  enter("policy");
  const { web } = webs;
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await loadRepositoryKnowledgePolicy(input.root).catch(() => ({})),
  );
  enter("headers");
  const kindOf = (target: RelationWebDocuments) => (path: string) =>
    documentFreshnessKind({
      path,
      recordRoots,
      historical: target.documents.get(path)?.historical ?? false,
      toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
    });
  const living = (target: RelationWebDocuments) => (path: string) =>
    kindOf(target)(path) === "living";
  const authored = new Set(change.authoredPaths);
  const changedPaths = [...authored].filter((path) => existsSync(resolve(input.root, path)));
  const deletedPaths = [...authored].filter((path) => !existsSync(resolve(input.root, path)));
  let previous;
  try {
    previous = await previousHeaderExtractions(
      gitDocumentLifecyclePort(input.root),
      web,
      change.baseRevision,
      changedPaths,
    );
  } catch {
    return { reasonCode: "relation_web_stale" };
  }
  enter("suspicion_sets");
  const sets = await readDocumentFreshnessSuspicionSets(input.stateRoot ?? input.root);
  enter("judgment");
  const confirmed = confirmedThisTurn(input.root, sets, input.turnStartedAt);
  const { suspicions: all } = documentFreshnessSuspicionsFor({
    web,
    change: { changedPaths, deletedPaths, previousExtractions: previous },
    kindOf: kindOf(web),
    summaryMinimumAreas,
  });
  const suspicions = all.filter(
    (suspicion) => !authored.has(suspicion.documentPath) && !confirmed.has(suspicion.documentPath),
  );
  const summary = summaryNotice(webs.previous, web, living, summaryMinimumAreas);
  const notice = documentFreshnessNotice(suspicions, SUBJECT);
  const blockReason = notice === null ? null : [notice, summary].filter(Boolean).join("\n");
  return { suspicions, blockReason, summary, authored };
}

/**
 * ADR-0716 section 4: the turn end looks up the suspicions the paths the turn authored raise,
 * after refreshing the web. A document the turn updated, or one confirmed during the turn at its
 * current bytes, is settled. With `record`, the turn end records one set with every commit the
 * turn created, even when it finds nothing, so the resident never checks them again, and settles
 * the open entries this checkout left earlier for the documents the turn updated. Without it (the declaration
 * check), nothing is written. A web it cannot refresh is unchecked, never passed, and so is a step
 * that fails: it comes back as a result, so a caller with a second checkout keeps that one's.
 */
export async function checkDocumentFreshnessAtTurnEnd(input: {
  /** The checkout the turn worked in. */
  root: string;
  /** Where suspicion state lives; defaults to `root`. */
  stateRoot?: string;
  change: DocumentFreshnessTurnChange;
  /** When the turn was prepared; a confirmation counts only when made after it. */
  turnStartedAt: Date;
  sessionDigest: string;
  checkoutDigest: string;
  workId: string | null;
  now: Date;
  record: boolean;
  /**
   * `performance.now()` after which a recording check stops before its next step, the web refresh
   * and its write included, and records `deadline_exceeded` instead of a set: a check its caller
   * stopped waiting for must neither leave open entries the turn never saw nor keep running.
   */
  deadlineAt?: number;
}): Promise<DocumentFreshnessTurnEnd> {
  const stateRoot = input.stateRoot ?? input.root;
  const { change } = input;
  const changeDigest = documentFreshnessTurnChangeDigest(change);
  // Only a recording check is bounded: the declaration check writes nothing and waits for its answer.
  const deadlineAt = input.record ? input.deadlineAt : undefined;
  let step: TurnEndStep = "before_check";
  const enter = (next: TurnEndStep) => {
    // Past the bound the step that ran over stays named; the next one never starts.
    stopPastDeadline(deadlineAt);
    step = next;
  };
  const unchecked = async (reasonCode: DocumentFreshnessUncheckedChange["reasonCode"]) => {
    if (input.record)
      await recordDocumentFreshnessUncheckedChange(stateRoot, {
        enforcementPoint: "turn_end",
        changeDigest,
        reasonCode,
        occurredAt: input.now.toISOString(),
        baseRevision: change.baseRevision,
        failedStep: step,
        checkoutDigest: input.checkoutDigest,
      }).catch(() => undefined);
    return {
      status: "unchecked" as const,
      reasonCode,
      notice: documentFreshnessUncheckedNotice(SUBJECT, reasonCode),
    };
  };
  let found: TurnEndLookup;
  try {
    found = await lookUpTurnEnd(input, deadlineAt, enter);
    // Nothing is recorded past the bound: the caller stopped waiting, and the turn never saw it.
    enter("record");
  } catch (error) {
    return unchecked(
      error instanceof WorkDeadlineExceededError ? "deadline_exceeded" : "check_failed",
    );
  }
  if ("reasonCode" in found) return unchecked(found.reasonCode);
  const { suspicions, blockReason, summary, authored } = found;
  if (!input.record)
    return {
      status: "checked",
      suspicions,
      blockReason,
      summaryNotice: summary,
      suspicionSetId: null,
    };
  const occurredAt = input.now.toISOString();
  const set: DocumentFreshnessSuspicionSetV1 = {
    schemaVersion: 1,
    // A turn that moved ends in two checkouts at once, where the same change has the same digest.
    suspicionSetId: stableId("kfsus", {
      changeDigest,
      occurredAt,
      point: "turn_end",
      checkout: input.checkoutDigest,
    }),
    enforcementPoint: "turn_end",
    changeDigest,
    baseRevision: change.baseRevision,
    headRevision: change.headRevision,
    workId: input.workId,
    occurredAt,
    documents: suspicions.slice(0, MAXIMUM_SUSPECT_DOCUMENTS).map((suspicion) => ({
      ...suspicion,
      suspectedHash: documentFreshnessCurrentHash(input.root, suspicion.documentPath),
      settlement: null,
    })),
    truncatedCount: Math.max(0, suspicions.length - MAXIMUM_SUSPECT_DOCUMENTS),
    sessionDigest: input.sessionDigest,
    checkoutDigest: input.checkoutDigest,
    checkedCommits: change.createdCommits.slice(0, MAXIMUM_CHECKED_COMMITS),
    // A block already carried the summary change; otherwise the next turn's delta does.
    ...(blockReason === null && summary !== null ? { summaryNotice: summary } : {}),
  };
  try {
    await updateDocumentFreshnessSuspicionSets(stateRoot, input.now, (current) => [
      ...settleUpdatedEntries(current, input.checkoutDigest, authored, occurredAt),
      set,
    ]);
  } catch {
    const result = await unchecked("store_unavailable");
    return { ...result, notice: [blockReason, result.notice].filter(Boolean).join("\n") };
  }
  await clearMissesOfCheckedCommits(stateRoot, {
    starts: input.change.commitStarts,
    checked: new Set(set.checkedCommits),
    checkoutDigest: input.checkoutDigest,
    turnStartedAt: input.turnStartedAt,
    now: input.now,
  });
  return {
    status: "checked",
    suspicions,
    blockReason,
    summaryNotice: summary,
    suspicionSetId: set.suspicionSetId,
  };
}

/**
 * The open entries this checkout's commit gate and earlier turn ends left for documents this turn
 * updated, settled as `updated`.
 */
function settleUpdatedEntries(
  sets: DocumentFreshnessSuspicionSetV1[],
  checkoutDigest: string,
  authored: ReadonlySet<string>,
  occurredAt: string,
): DocumentFreshnessSuspicionSetV1[] {
  return sets.map((set) =>
    set.enforcementPoint === "resident" || set.checkoutDigest !== checkoutDigest
      ? set
      : {
          ...set,
          documents: set.documents.map((document) =>
            document.settlement === null && authored.has(document.documentPath)
              ? {
                  ...document,
                  settlement: { settlement: "updated", documentHash: null, occurredAt },
                }
              : document,
          ),
        },
  );
}
