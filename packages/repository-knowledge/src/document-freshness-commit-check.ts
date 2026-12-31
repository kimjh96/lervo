import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  documentFreshnessCommitSuspicions,
  type DocumentFreshnessMergeSides,
} from "./document-freshness-commit-gate.js";
import {
  documentFreshnessCheckoutDigest,
  documentFreshnessKind,
} from "./document-freshness-kind.js";
import {
  documentFreshnessNotice,
  documentFreshnessUncheckedNotice,
} from "./document-freshness-notice.js";
import {
  documentFreshnessPointerEdges,
  documentFreshnessPointerKey,
} from "./document-freshness-pointer-edges.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import {
  documentFreshnessSettlementHistory,
  MAXIMUM_SUSPECT_DOCUMENTS,
  documentFreshnessSuspicionSetId,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  recordDocumentFreshnessSuspicionSet,
} from "./document-freshness-suspicion-store.js";
import {
  recordDocumentFreshnessUncheckedChange,
  type DocumentFreshnessUncheckedChange,
} from "./document-freshness-unchecked-store.js";
import type { DocumentFreshnessSuspicion } from "./document-freshness-suspicion.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import {
  readRelationWebNeighborhood,
  type RelationNeighborhoodChange,
} from "./relation-web-neighborhood.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";
import type { RelationWeb } from "./relation-web.js";

/** ADR-0716 section 3: the commit gate's own bound inside the hook's two-second watchdog. */
export const DOCUMENT_FRESHNESS_COMMIT_GATE_MS = 500;

export type DocumentFreshnessCommitCheck =
  | { status: "checked"; suspicionSetId: string | null; notice: string | null }
  | {
      status: "unchecked";
      reasonCode: DocumentFreshnessUncheckedChange["reasonCode"];
      notice: string;
    };

/** Why a commit's paths are not known, in place of the list. */
export interface DocumentFreshnessUnlistedPaths {
  reasonCode: Extract<
    DocumentFreshnessUncheckedChange["reasonCode"],
    "staged_paths_unavailable" | "staged_paths_timed_out" | "deadline_exceeded" | "check_failed"
  >;
  /** What the listing said, when it said anything. */
  failure?: string;
}

const isUnlisted = (
  paths: readonly string[] | DocumentFreshnessUnlistedPaths,
): paths is DocumentFreshnessUnlistedPaths => "reasonCode" in paths;

/** The codes that say the time ran out, not that something failed. */
const OUT_OF_TIME: ReadonlySet<string> = new Set(["staged_paths_timed_out", "deadline_exceeded"]);

const SUBJECT = "this commit";

/** `sha256` of the text of one line, binding a confirmation to the line that names its target. */
export function documentFreshnessLineHash(content: string, line: number): string | null {
  const text = content.split(/\r?\n/u)[line - 1];
  return text === undefined ? null : sha256(text);
}

/** The steps of a commit check, in order; a miss names the one that ran past the bound. */
export type DocumentFreshnessCommitStep =
  | "before_check"
  | "staged_paths"
  | "relation_web"
  | "policy"
  | "judgment"
  | "suspicion_sets"
  | "record";

function readWeb(root: string, change: RelationNeighborhoodChange): RelationWeb | null {
  return readRelationWebNeighborhood(resolve(root, RELATION_WEB_STATE_PATH), change);
}

/** Pointer edges proven by the stored settlements, checked against the line text now. */
function pointerPredicate(root: string, sets: readonly DocumentFreshnessSuspicionSetV1[]) {
  const pointers = documentFreshnessPointerEdges(documentFreshnessSettlementHistory(sets));
  if (pointers.size === 0) return () => false;
  const contents = new Map<string, string | null>();
  return ({
    documentPath,
    target,
    line,
  }: {
    documentPath: string;
    target: string;
    line: number;
  }) => {
    if (line <= 0) return false;
    if (!contents.has(documentPath))
      contents.set(
        documentPath,
        (() => {
          try {
            return readFileSync(resolve(root, documentPath), "utf8");
          } catch {
            return null;
          }
        })(),
      );
    const content = contents.get(documentPath);
    const lineHash = content == null ? null : documentFreshnessLineHash(content, line);
    return (
      lineHash !== null && pointers.has(documentFreshnessPointerKey(documentPath, target, lineHash))
    );
  };
}

function suspicionSet(input: {
  suspicions: readonly DocumentFreshnessSuspicion[];
  changeDigest: string;
  baseRevision: string | null;
  workId: string | null;
  now: Date;
  checkoutDigest: string;
}): DocumentFreshnessSuspicionSetV1 {
  const occurredAt = input.now.toISOString();
  return {
    schemaVersion: 1,
    suspicionSetId: documentFreshnessSuspicionSetId({
      changeDigest: input.changeDigest,
      occurredAt,
    }),
    enforcementPoint: "commit_gate",
    changeDigest: input.changeDigest,
    baseRevision: input.baseRevision,
    headRevision: null,
    workId: input.workId,
    occurredAt,
    documents: input.suspicions
      .slice(0, MAXIMUM_SUSPECT_DOCUMENTS)
      .map((suspicion) => ({ ...suspicion, settlement: null })),
    truncatedCount: Math.max(0, input.suspicions.length - MAXIMUM_SUSPECT_DOCUMENTS),
    checkoutDigest: input.checkoutDigest,
  };
}

/**
 * ADR-0716 section 3: checks one commit's staged paths against the stored relation web, records
 * the suspicions, and returns the notice to print. It never holds the commit. It reads only the
 * part of the web the staged paths reach, and the stored suspicion sets only when it found a
 * suspicion, so its cost follows the commit. A missing or unreadable web, a store it cannot write,
 * or a check past the bound is recorded as unchecked with the step that failed, so the turn end or
 * the resident checks that commit; it is never reported as passed.
 */
export async function checkDocumentFreshnessAtCommit(input: {
  /** The checkout being committed: its files and policy. */
  root: string;
  /**
   * Where suspicion state lives and whose stored web stands in when the checkout has none, such
   * as the main checkout of a linked worktree. Defaults to `root`.
   */
  stateRoot?: string;
  /** Every path the commit may change, or why they could not be listed. */
  stagedPaths: readonly string[] | DocumentFreshnessUnlistedPaths;
  /** Set when the commit ends a merge. */
  merge?: DocumentFreshnessMergeSides | undefined;
  /**
   * The commit HEAD is on before this one, which a miss names so that the turn end clears it only
   * after it checked the commit made from there. Absent when the caller could not know it.
   */
  startRevision?: string | undefined;
  now: Date;
  workId?: string | null;
  deadlineMs?: number;
  /** The caller's step that used the time when `deadlineMs` leaves none. */
  callerStep?: DocumentFreshnessCommitStep;
  clock?: () => number;
}): Promise<DocumentFreshnessCommitCheck> {
  const clock = input.clock ?? (() => performance.now());
  const started = clock();
  const deadlineMs = input.deadlineMs ?? DOCUMENT_FRESHNESS_COMMIT_GATE_MS;
  const late = () => clock() - started > deadlineMs;
  const stateRoot = input.stateRoot ?? input.root;
  const checkoutDigest = documentFreshnessCheckoutDigest(input.root);
  const { stagedPaths } = input;
  const unlisted = isUnlisted(stagedPaths) ? stagedPaths : null;
  const unlistedDigest = () =>
    sha256(
      canonicalJson({
        staged: isUnlisted(stagedPaths) ? null : stagedPaths,
        at: input.now.toISOString(),
      }),
    );
  const unchecked = async (
    reasonCode: DocumentFreshnessUncheckedChange["reasonCode"],
    changeDigest: string,
    failedStep: DocumentFreshnessCommitStep,
    { notice = null, failure }: { notice?: string | null; failure?: string | undefined } = {},
  ): Promise<DocumentFreshnessCommitCheck> => {
    await recordDocumentFreshnessUncheckedChange(stateRoot, {
      enforcementPoint: "commit_gate",
      changeDigest,
      reasonCode,
      occurredAt: input.now.toISOString(),
      checkoutDigest,
      failedStep,
      ...(failure === undefined ? {} : { failure }),
      ...(input.startRevision === undefined ? {} : { baseRevision: input.startRevision }),
    }).catch(() => undefined);
    const line = documentFreshnessUncheckedNotice(SUBJECT, reasonCode);
    return {
      status: "unchecked",
      reasonCode,
      notice: notice === null ? line : `${notice}\n${line}`,
    };
  };
  const withoutPaths = ({ reasonCode, failure }: DocumentFreshnessUnlistedPaths) =>
    unchecked(reasonCode, unlistedDigest(), input.callerStep ?? "staged_paths", { failure });
  // A listing that failed says so also when it used up the time.
  if (unlisted !== null && !OUT_OF_TIME.has(unlisted.reasonCode)) return withoutPaths(unlisted);
  // A caller with no time left gets the unchecked record, not a read it would be stopped in.
  if (deadlineMs <= 0)
    return unchecked("deadline_exceeded", unlistedDigest(), input.callerStep ?? "before_check");
  if (isUnlisted(stagedPaths)) return withoutPaths(stagedPaths);
  const staged = [...new Set(stagedPaths)].sort();
  // A commit that changes no path can make no document suspect.
  if (staged.length === 0) return { status: "checked", suspicionSetId: null, notice: null };
  const present = new Set(staged.filter((path) => existsSync(resolve(input.root, path))));
  const change = {
    changedPaths: [...present],
    deletedPaths: staged.filter((path) => !present.has(path)),
  };
  const web =
    readWeb(input.root, change) ?? (stateRoot === input.root ? null : readWeb(stateRoot, change));
  const changeDigest = sha256(canonicalJson({ base: web?.observedRevision ?? null, staged }));
  if (web === null) return unchecked("relation_web_missing", changeDigest, "relation_web");
  if (late()) return unchecked("deadline_exceeded", changeDigest, "relation_web");
  // An unreadable policy keeps the default record roots and threshold; the notice still holds.
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await loadRepositoryKnowledgePolicy(input.root).catch(() => ({})),
  );
  if (late()) return unchecked("deadline_exceeded", changeDigest, "policy");
  const suspicionsWith = (pointer?: ReturnType<typeof pointerPredicate>) =>
    documentFreshnessCommitSuspicions({
      web,
      stagedPaths: staged,
      merge: input.merge,
      exists: (path) => present.has(path),
      kindOf: (path) =>
        documentFreshnessKind({
          path,
          recordRoots,
          historical: web.documents.get(path)?.historical ?? false,
          toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
        }),
      summaryMinimumAreas,
      ...(pointer === undefined ? {} : { pointer }),
    });
  const found = suspicionsWith();
  if (late()) return unchecked("deadline_exceeded", changeDigest, "judgment");
  // A pointer edge only takes reasons away, so without a suspicion no stored set can matter.
  if (found.length === 0) return { status: "checked", suspicionSetId: null, notice: null };
  const sets = await readDocumentFreshnessSuspicionSets(stateRoot);
  const suspicions = suspicionsWith(pointerPredicate(input.root, sets));
  if (late()) return unchecked("deadline_exceeded", changeDigest, "suspicion_sets");
  const notice = documentFreshnessNotice(suspicions, SUBJECT);
  if (suspicions.length === 0) return { status: "checked", suspicionSetId: null, notice };
  const set = suspicionSet({
    suspicions,
    changeDigest,
    baseRevision: web.observedRevision,
    workId: input.workId ?? null,
    now: input.now,
    checkoutDigest,
  });
  try {
    await recordDocumentFreshnessSuspicionSet(stateRoot, input.now, set);
  } catch {
    return unchecked("store_unavailable", changeDigest, "record", { notice });
  }
  return { status: "checked", suspicionSetId: set.suspicionSetId, notice };
}
