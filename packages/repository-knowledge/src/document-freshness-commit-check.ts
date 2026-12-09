import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { documentFreshnessCommitSuspicions } from "./document-freshness-commit-gate.js";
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
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  recordDocumentFreshnessSuspicionSet,
  recordDocumentFreshnessUncheckedChange,
  type DocumentFreshnessUncheckedChange,
} from "./document-freshness-suspicion-store.js";
import type { DocumentFreshnessSuspicion } from "./document-freshness-suspicion.js";
import { GENERATED_DURABLE_INSTRUCTION_DIRECTORY } from "./generated-durable-instructions.js";
import { canonicalJson, sha256, stableId } from "./integrity.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readRelationWebStore, RELATION_WEB_STATE_PATH } from "./relation-web-store.js";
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

const SUBJECT = "this commit";

/** `sha256` of the text of one line, binding a confirmation to the line that names its target. */
export function documentFreshnessLineHash(content: string, line: number): string | null {
  const text = content.split(/\r?\n/u)[line - 1];
  return text === undefined ? null : sha256(text);
}

function readWeb(root: string): RelationWeb | null {
  try {
    return readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  } catch {
    return null;
  }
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
    suspicionSetId: stableId("kfsus", { changeDigest: input.changeDigest, occurredAt }),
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

async function unchecked(
  root: string,
  reasonCode: DocumentFreshnessUncheckedChange["reasonCode"],
  changeDigest: string,
  now: Date,
  notice: string | null = null,
): Promise<DocumentFreshnessCommitCheck> {
  await recordDocumentFreshnessUncheckedChange(root, {
    enforcementPoint: "commit_gate",
    changeDigest,
    reasonCode,
    occurredAt: now.toISOString(),
  }).catch(() => undefined);
  const line = documentFreshnessUncheckedNotice(SUBJECT, reasonCode);
  return { status: "unchecked", reasonCode, notice: notice === null ? line : `${notice}\n${line}` };
}

/**
 * ADR-0716 section 3: checks one commit's staged paths against the stored relation web, records
 * the suspicions, and returns the notice to print. It never holds the commit. A missing or
 * unreadable web, a store it cannot write, or a check past the bound is recorded as unchecked, so
 * the turn end or the resident checks that commit; it is never reported as passed.
 */
export async function checkDocumentFreshnessAtCommit(input: {
  /** The checkout being committed: its files and policy. */
  root: string;
  /**
   * Where suspicion state lives and whose stored web stands in when the checkout has none, such
   * as the main checkout of a linked worktree. Defaults to `root`.
   */
  stateRoot?: string;
  /** Every path the commit may change; null when Git could not list them. */
  stagedPaths: readonly string[] | null;
  now: Date;
  workId?: string | null;
  deadlineMs?: number;
  clock?: () => number;
}): Promise<DocumentFreshnessCommitCheck> {
  const clock = input.clock ?? (() => performance.now());
  const started = clock();
  const deadlineMs = input.deadlineMs ?? DOCUMENT_FRESHNESS_COMMIT_GATE_MS;
  const late = () => clock() - started > deadlineMs;
  const stateRoot = input.stateRoot ?? input.root;
  // A caller with no time left gets the unchecked record, not a read it would be stopped in.
  if (deadlineMs <= 0)
    return unchecked(
      stateRoot,
      "deadline_exceeded",
      sha256(canonicalJson({ staged: input.stagedPaths, at: input.now.toISOString() })),
      input.now,
    );
  if (input.stagedPaths === null)
    return unchecked(
      stateRoot,
      "staged_paths_unavailable",
      sha256(canonicalJson({ staged: null, at: input.now.toISOString() })),
      input.now,
    );
  const staged = [...new Set(input.stagedPaths)].sort();
  const web = readWeb(input.root) ?? (stateRoot === input.root ? null : readWeb(stateRoot));
  const changeDigest = sha256(canonicalJson({ base: web?.observedRevision ?? null, staged }));
  if (web === null) return unchecked(stateRoot, "relation_web_missing", changeDigest, input.now);
  if (late()) return unchecked(stateRoot, "deadline_exceeded", changeDigest, input.now);
  // An unreadable policy keeps the default record roots and threshold; the notice still holds.
  const { recordRoots, summaryMinimumAreas } = documentFreshnessPolicy(
    await loadRepositoryKnowledgePolicy(input.root).catch(() => ({})),
  );
  const sets = await readDocumentFreshnessSuspicionSets(stateRoot);
  if (late()) return unchecked(stateRoot, "deadline_exceeded", changeDigest, input.now);
  const suspicions = documentFreshnessCommitSuspicions({
    web,
    stagedPaths: staged,
    exists: (path) => existsSync(resolve(input.root, path)),
    kindOf: (path) =>
      documentFreshnessKind({
        path,
        recordRoots,
        historical: web.documents.get(path)?.historical ?? false,
        toolGenerated: path.startsWith(`${GENERATED_DURABLE_INSTRUCTION_DIRECTORY}/`),
      }),
    summaryMinimumAreas,
    pointer: pointerPredicate(input.root, sets),
  });
  if (late()) return unchecked(stateRoot, "deadline_exceeded", changeDigest, input.now);
  const notice = documentFreshnessNotice(suspicions, SUBJECT);
  if (suspicions.length === 0) return { status: "checked", suspicionSetId: null, notice };
  const set = suspicionSet({
    suspicions,
    changeDigest,
    baseRevision: web.observedRevision,
    workId: input.workId ?? null,
    now: input.now,
    checkoutDigest: documentFreshnessCheckoutDigest(input.root),
  });
  try {
    await recordDocumentFreshnessSuspicionSet(stateRoot, input.now, set);
  } catch {
    return unchecked(stateRoot, "store_unavailable", changeDigest, input.now, notice);
  }
  return { status: "checked", suspicionSetId: set.suspicionSetId, notice };
}
