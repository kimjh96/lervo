import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { documentFreshnessKind } from "./document-freshness-kind.js";
import {
  documentFreshnessNotice,
  documentFreshnessUncheckedNotice,
} from "./document-freshness-notice.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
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
  recordDocumentFreshnessUncheckedChange,
  updateDocumentFreshnessSuspicionSets,
  type DocumentFreshnessUncheckedChange,
} from "./document-freshness-suspicion-store.js";
import {
  documentFreshnessSuspicionActionable,
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb, refreshRelationWeb } from "./relation-web-refresh.js";
import type { RelationWeb } from "./relation-web.js";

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

function documentHash(root: string, path: string): string | null {
  try {
    return sha256(readFileSync(resolve(root, path)));
  } catch {
    return null;
  }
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
        document.settlement.documentHash === documentHash(root, document.documentPath)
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
  before: RelationWeb | null,
  after: RelationWeb,
  living: (web: RelationWeb) => (path: string) => boolean,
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
): Promise<{ web: RelationWeb; previous: RelationWeb | null } | null> {
  if (!record) {
    try {
      return { web: await readCurrentRelationWeb(root), previous: null };
    } catch {
      return null;
    }
  }
  const refresh = await refreshRelationWeb(root, { commands: "stored", now });
  return refresh.status === "current" ? { web: refresh.web, previous: refresh.previous } : null;
}

/**
 * ADR-0716 section 4: the turn end looks up the suspicions the paths the turn authored raise,
 * after refreshing the web. A document the turn updated, or one confirmed during the turn at its
 * current bytes, is settled. With `record`, the turn end records one set with every commit the
 * turn created, even when it finds nothing, so the resident never checks them again, and settles
 * the open entries this checkout left earlier for the documents the turn updated. Without it (the declaration
 * check), nothing is written. A web it cannot refresh is unchecked, never passed.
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
   * `performance.now()` after which nothing is recorded: a check its caller stopped waiting for
   * must not leave open entries the turn never saw, so it records `deadline_exceeded` instead.
   */
  deadlineAt?: number;
}): Promise<DocumentFreshnessTurnEnd> {
  const stateRoot = input.stateRoot ?? input.root;
  const { change } = input;
  const changeDigest = sha256(
    canonicalJson({
      base: change.baseRevision,
      head: change.headRevision,
      authored: [...change.authoredPaths].sort(),
    }),
  );
  const unchecked = async (reasonCode: DocumentFreshnessUncheckedChange["reasonCode"]) => {
    if (input.record)
      await recordDocumentFreshnessUncheckedChange(stateRoot, {
        enforcementPoint: "turn_end",
        changeDigest,
        reasonCode,
        occurredAt: input.now.toISOString(),
        baseRevision: change.baseRevision,
      }).catch(() => undefined);
    return {
      status: "unchecked" as const,
      reasonCode,
      notice: documentFreshnessUncheckedNotice(SUBJECT, reasonCode),
    };
  };
  const webs = await webForTurn(input.root, input.record, input.now);
  if (webs === null) return unchecked("relation_web_stale");
  const { web } = webs;
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await loadRepositoryKnowledgePolicy(input.root).catch(() => ({})),
  );
  const kindOf = (target: RelationWeb) => (path: string) =>
    documentFreshnessKind({
      path,
      recordRoots,
      historical: target.documents.get(path)?.historical ?? false,
      toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
    });
  const living = (target: RelationWeb) => (path: string) => kindOf(target)(path) === "living";
  const authored = new Set(change.authoredPaths);
  const changedPaths = [...authored].filter((path) => existsSync(resolve(input.root, path)));
  const deletedPaths = [...authored].filter((path) => !existsSync(resolve(input.root, path)));
  let previous;
  try {
    previous = await previousHeaderExtractions(input.root, web, change.baseRevision, changedPaths);
  } catch {
    return unchecked("relation_web_stale");
  }
  const sets = await readDocumentFreshnessSuspicionSets(stateRoot);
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
  if (input.record && input.deadlineAt !== undefined && performance.now() > input.deadlineAt)
    return unchecked("deadline_exceeded");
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
    suspicionSetId: stableId("kfsus", { changeDigest, occurredAt, point: "turn_end" }),
    enforcementPoint: "turn_end",
    changeDigest,
    baseRevision: change.baseRevision,
    headRevision: change.headRevision,
    workId: input.workId,
    occurredAt,
    documents: suspicions
      .slice(0, MAXIMUM_SUSPECT_DOCUMENTS)
      .map((suspicion) => ({ ...suspicion, settlement: null })),
    truncatedCount: Math.max(0, suspicions.length - MAXIMUM_SUSPECT_DOCUMENTS),
    sessionDigest: input.sessionDigest,
    checkoutDigest: input.checkoutDigest,
    checkedCommits: change.createdCommits.slice(0, MAXIMUM_CHECKED_COMMITS),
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

/**
 * ADR-0716 section 4: the second `Stop` lets the turn end. The open entries of the session's
 * newest turn-end set become `unresolved`, bound to its work, and wait for that work's next turn
 * for 24 hours before the queue takes them.
 */
export async function settleDocumentFreshnessTurnEndUnresolved(input: {
  stateRoot: string;
  sessionDigest: string;
  workId: string | null;
  now: Date;
}): Promise<number> {
  let settled = 0;
  await updateDocumentFreshnessSuspicionSets(input.stateRoot, input.now, (sets) => {
    const newest = sets
      .filter(
        (set) => set.enforcementPoint === "turn_end" && set.sessionDigest === input.sessionDigest,
      )
      .sort((left, right) => (left.occurredAt < right.occurredAt ? 1 : -1))[0];
    if (newest === undefined) return sets;
    return sets.map((set) =>
      set.suspicionSetId !== newest.suspicionSetId
        ? set
        : {
            ...set,
            workId: set.workId ?? input.workId,
            documents: set.documents.map((document) => {
              if (document.settlement !== null || !documentFreshnessSuspicionActionable(document))
                return document;
              settled += 1;
              return {
                ...document,
                settlement: {
                  settlement: "unresolved",
                  documentHash: null,
                  occurredAt: input.now.toISOString(),
                },
              };
            }),
          },
    );
  });
  return settled;
}
