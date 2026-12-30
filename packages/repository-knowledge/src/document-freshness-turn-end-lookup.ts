// What a turn end finds: the suspicions its paths raise and the documents it leaves unlinked. It
// brings the relation web to the turn; `document-freshness-turn-end.ts` records what was found.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { documentFreshnessKind } from "./document-freshness-kind.js";
import { documentFreshnessCurrentHash } from "./document-freshness-unresolved.js";
import { documentFreshnessNotice, documentUnlinkedNotice } from "./document-freshness-notice.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import { gitDocumentLifecyclePort } from "./document-lifecycle-git.js";
import { previousHeaderExtractions } from "./document-freshness-previous-headers.js";
import { documentFreshnessSummaryNotice } from "./document-freshness-summary-notice.js";
import {
  documentFreshnessEntryAnswered,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import { readDocumentFreshnessSuspicionSets } from "./document-freshness-suspicion-store.js";
import type { DocumentFreshnessCommitStart } from "./document-freshness-commit-misses.js";
import {
  documentFreshnessSuspicionsFor,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import { withoutReason } from "./document-unlinked-backlog.js";
import { readUnlinkedBacklog } from "./document-unlinked-backlog-store.js";
import {
  documentsLeftUnlinked,
  documentsUnlinkedBefore,
  linksStoredBefore,
  unlinkedDocuments,
} from "./document-unlinked-turn-end.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import {
  refreshRelationWebOfChange,
  type RelationWebOfChange,
  type RelationWebRefreshFailure,
} from "./relation-web-change-refresh.js";
import type { RelationNeighborhoodChange } from "./relation-web-neighborhood.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import type { RelationWebDocuments } from "./relation-web.js";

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

export interface TurnEndInput {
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
}

/** What the notices of a turn end call it. */
export const TURN_END_SUBJECT = "this turn";

/**
 * Documents an agent confirmed during this turn at their current bytes. A confirmation settles the
 * change it answered; a later turn's change asks again, and only pointer edges quiet an edge. An
 * answer to the background's question says nothing about the turn's change (ADR-1137).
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
        !documentFreshnessEntryAnswered(document) &&
        Date.parse(document.settlement.occurredAt) >= turnStartedAt.getTime() &&
        document.settlement.documentHash ===
          documentFreshnessCurrentHash(root, document.documentPath)
      )
        confirmed.add(document.documentPath);
  return confirmed;
}

export function failureOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a turn is judged on. */
export interface TurnWeb {
  change: RelationNeighborhoodChange;
  webs: RelationWebOfChange;
  /** What the turn's documents linked before the web was brought to it. */
  linkedBefore: readonly string[];
}

/** The web of a turn, or why it cannot be brought up to date. */
export async function webOfTurn(
  input: Pick<TurnEndInput, "root" | "change" | "now" | "record">,
  deadlineAt: number | undefined,
): Promise<TurnWeb | RelationWebRefreshFailure> {
  const { root, now } = input;
  const authored = [...new Set(input.change.authoredPaths)];
  const changedPaths = authored.filter((path) => existsSync(resolve(root, path)));
  const present = new Set(changedPaths);
  const change = { changedPaths, deletedPaths: authored.filter((path) => !present.has(path)) };
  if (input.record) {
    const linkedBefore = linksStoredBefore(root, change);
    const webs = await refreshRelationWebOfChange(root, { now, change, deadlineAt });
    return "failure" in webs ? webs : { change, webs, linkedBefore };
  }
  try {
    const webs = { web: await readCurrentRelationWeb(root), summaries: null };
    return { change, webs, linkedBefore: [] };
  } catch (error) {
    return { failure: failureOf(error) };
  }
}

/** The steps of a turn-end check, in order; a miss names the one that ran past the bound. */
export type TurnEndStep =
  | "before_check"
  | "relation_web"
  | "policy"
  | "headers"
  | "suspicion_sets"
  | "links"
  | "judgment"
  | "record";

export type TurnEndLookup =
  | ({ reasonCode: "relation_web_stale" } & RelationWebRefreshFailure)
  | {
      suspicions: DocumentFreshnessSuspicion[];
      blockReason: string | null;
      summary: string | null;
      authored: ReadonlySet<string>;
      /** The documents the block names because nothing links them. */
      unlinked: readonly string[];
      /** Those an earlier turn end here named, and something links now. */
      linkedSince: ReadonlySet<string>;
    };

/**
 * What the turn end has to say of unlinked documents. One an earlier turn in this checkout was told
 * of is not named again until it was linked in between, and one with a kept reason not at all
 * (ADR-1108). Reasons that cannot be read are none here, so the question may repeat; health says
 * that they cannot be read.
 */
export async function lookUpUnlinked(
  input: Pick<TurnEndInput, "root" | "stateRoot" | "change" | "checkoutDigest">,
  { change, linkedBefore }: Pick<TurnWeb, "change" | "linkedBefore">,
  sets: readonly DocumentFreshnessSuspicionSetV1[],
): Promise<{ unlinked: string[]; linkedSince: Set<string> }> {
  const { root } = input;
  const { named, told } = documentsUnlinkedBefore(sets, input.checkoutDigest);
  const still = new Set(unlinkedDocuments(root, [...named]));
  const git = gitDocumentLifecyclePort(root);
  const left = await documentsLeftUnlinked(
    root,
    git,
    input.change.baseRevision,
    change,
    linkedBefore,
  );
  const { backlog } = await readUnlinkedBacklog(input.stateRoot ?? root);
  return {
    unlinked: withoutReason(backlog, left).filter((path) => !told.has(path)),
    linkedSince: new Set([...named].filter((path) => !still.has(path))),
  };
}

/**
 * The suspicions the turn's authored paths raise, without recording anything. Past `deadlineAt`,
 * `enter` stops it before its next step with `WorkDeadlineExceededError`, so an abandoned turn end neither
 * writes the web nor keeps reading the checkout.
 */
export async function lookUpTurnEnd(
  input: Pick<
    TurnEndInput,
    "root" | "stateRoot" | "change" | "turnStartedAt" | "checkoutDigest" | "now" | "record"
  >,
  deadlineAt: number | undefined,
  enter: (step: TurnEndStep) => void,
): Promise<TurnEndLookup> {
  const { change } = input;
  const authored = new Set(change.authoredPaths);
  enter("relation_web");
  const turn = await webOfTurn(input, deadlineAt);
  if ("failure" in turn) return { reasonCode: "relation_web_stale", failure: turn.failure };
  enter("policy");
  const { changedPaths, deletedPaths } = turn.change;
  const { web, summaries } = turn.webs;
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
  let previous;
  try {
    previous = await previousHeaderExtractions(
      gitDocumentLifecyclePort(input.root),
      web,
      change.baseRevision,
      changedPaths,
    );
  } catch (error) {
    return { reasonCode: "relation_web_stale", failure: failureOf(error) };
  }
  enter("suspicion_sets");
  const sets = await readDocumentFreshnessSuspicionSets(input.stateRoot ?? input.root);
  enter("links");
  const { unlinked, linkedSince } = input.record
    ? await lookUpUnlinked(input, turn, sets)
    : { unlinked: [], linkedSince: new Set<string>() };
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
  const summary = documentFreshnessSummaryNotice(summaries, living, summaryMinimumAreas);
  const notices = [
    documentFreshnessNotice(suspicions, TURN_END_SUBJECT),
    documentUnlinkedNotice(unlinked),
  ].filter((notice) => notice !== null);
  const blockReason =
    notices.length === 0 ? null : [...notices, summary].filter(Boolean).join("\n");
  return { suspicions, blockReason, summary, authored, unlinked, linkedSince };
}
