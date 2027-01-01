import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { inOneOrder } from "@lervo/name-order-contract";
import {
  comparedReverseHeaders,
  documentFreshnessOwnershipResolver,
  filesystemDocumentFreshnessOracle,
  readRelationWebStore,
  reverseHeaderCandidate,
  reverseHeaderDeclarations,
  sha256,
  RELATION_WEB_STATE_PATH,
  type DecisionComparisonStore,
  type DocumentFreshnessCandidateV1,
  type DocumentFreshnessHold,
  type DocumentFreshnessPolicy,
  type ReverseHeaderDeclaration,
} from "@lervo/repository-knowledge";

import { loadConvergenceDelegation, pathWithinConvergenceRoots } from "./delegation.js";
import { applyVerifiedFreshness } from "./freshness-auto-apply.js";
import { committedBlob } from "./freshness-commit.js";
import { workingBytes } from "./freshness-cycle-observation.js";
import { DocumentFreshnessOperationError, type FreshnessStorage } from "./freshness-document-io.js";
import { recordFreshnessCandidateOutcome } from "./freshness-events.js";
import {
  listFreshnessCandidates,
  listFreshnessHolds,
  writeFreshnessCandidate,
} from "./freshness-state-store.js";
import { KNOWLEDGE_OUTPUT_COMMIT_AUTHOR } from "./knowledge-output-commit.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";

const execute = promisify(execFile);

/** Reverse header records one back-link step edits; each is its own commit. */
export const MAXIMUM_REVERSE_HEADER_DOCUMENTS_PER_CYCLE = 8;

export async function checkoutHead(root: string): Promise<string | null> {
  return execute("git", ["-C", root, "rev-parse", "HEAD"]).then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
}

/**
 * Whether HEAD moved past `revision` only through Lervo's own knowledge commits, such as this
 * cycle's freshness applies. Then the web is behind only because of them and the next cycle
 * continues; any other change waits for the observation that the change itself reopens.
 */
async function onlyLervoCommitsSince(root: string, revision: string): Promise<boolean> {
  const authors = await execute("git", [
    "-C",
    root,
    "log",
    "--format=%ae",
    "--max-count=64",
    `${revision}..HEAD`,
  ]).then(
    ({ stdout }) => stdout.split("\n").filter((line) => line !== ""),
    () => null,
  );
  return (
    authors !== null &&
    authors.length > 0 &&
    authors.length < 64 &&
    authors.every((email) => email === KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email)
  );
}

function declarationKey(path: string, declaration: ReverseHeaderDeclaration): string {
  return [path, declaration.kind, declaration.by, declaration.part ?? ""].join("\u0000");
}

/**
 * Whether a candidate still answers for its lines. A superseded one wrote nothing, because its
 * record or a declaring record changed first, so its lines are proposed again from the new bytes.
 */
function answersForLines(candidate: DocumentFreshnessCandidateV1): boolean {
  return candidate.state !== "superseded";
}

/**
 * Reverse lines an earlier candidate already settles: every line of a candidate that was neither
 * superseded nor reverted, and the lines of a reverted one while its hold lasts. A reverted line is therefore not
 * written again during the hold, even when a later declaration gives the record another line, and
 * after the hold it may be written again, as any reverted freshness edit may be regenerated.
 */
function proposedLines(
  candidates: readonly DocumentFreshnessCandidateV1[],
  holds: readonly DocumentFreshnessHold[],
  now: Date,
): Set<string> {
  const held = new Set(
    holds.filter((hold) => Date.parse(hold.until) > now.getTime()).map((hold) => hold.candidateId),
  );
  const keys = new Set<string>();
  for (const candidate of candidates.filter(answersForLines)) {
    if (candidate.state === "reverted" && !held.has(candidate.candidateId)) continue;
    for (const declaration of candidate.mechanical?.declarations ?? [])
      keys.add(declarationKey(candidate.documentPath, declaration));
  }
  return keys;
}

/**
 * Lines the decision comparison found (ADR-0930), without any an earlier candidate wrote. A line
 * someone reverted is an answer to a judgment, so unlike a declared one it never comes back.
 */
function comparedLines(
  root: string,
  comparisons: DecisionComparisonStore | null | undefined,
  web: NonNullable<ReturnType<typeof readRelationWebStore>>,
  candidates: readonly DocumentFreshnessCandidateV1[],
): Map<string, ReverseHeaderDeclaration[]> {
  if (comparisons == null) return new Map();
  const written = new Set(
    candidates
      .filter(answersForLines)
      .flatMap((candidate) =>
        (candidate.mechanical?.declarations ?? []).map((declaration) =>
          declarationKey(candidate.documentPath, declaration),
        ),
      ),
  );
  const read = (path: string) => {
    try {
      return readFileSync(resolve(root, path), "utf8");
    } catch {
      // An unreadable record gets no line now; the pair stays listed as differing.
      return null;
    }
  };
  const found = comparedReverseHeaders({ store: comparisons, web, read });
  return new Map(
    [...found].map(([path, declarations]) => [
      path,
      declarations.filter((declaration) => !written.has(declarationKey(path, declaration))),
    ]),
  );
}

/** The committed bytes of a path, only when nobody holds an uncommitted edit of it. */
async function settledBytes(root: string, path: string): Promise<Buffer | null> {
  const [working, committed] = await Promise.all([
    workingBytes(root, path),
    committedBlob(root, path),
  ]);
  return working !== null && committed !== null && working.equals(committed) ? committed : null;
}

/**
 * Records a stored candidate's outcome and applies it. The outcome takes the candidate's own
 * creation time, so a candidate an interrupted step left `verified` records nothing twice. A
 * refused apply has already recorded why on the candidate; any other failure fails the step, which
 * names it, and the next step finishes the candidate.
 */
async function settleReverseHeaderCandidate(
  context: { storage: FreshnessStorage; now(): Date },
  candidate: DocumentFreshnessCandidateV1,
): Promise<boolean> {
  recordFreshnessCandidateOutcome({
    storage: context.storage,
    candidate,
    documentHash: candidate.sourceHash,
    occurredAt: candidate.createdAt,
  });
  try {
    return (await applyVerifiedFreshness(context, candidate)).state === "applied";
  } catch (error) {
    if (error instanceof DocumentFreshnessOperationError) return false;
    throw error;
  }
}

/**
 * ADR-0631: writes the reverse header lines decision records lack, through the freshness apply
 * path, with no provider call and no share of the freshness budget. The back-link step
 * (ADR-0852) calls it. It reads the stored relation web, and only when that web describes HEAD; a
 * web behind only Lervo's own knowledge commits reports `remaining`, so the next step continues.
 *
 * A record qualifies inside the delegation's canonical roots when it and every record declaring
 * its lines have committed bytes that nobody is editing, since the web reads working bytes. A line
 * an earlier candidate settles is not proposed again. A candidate an interrupted step left
 * `verified` is finished first. Each record is one verified candidate, at most
 * `maximumDocuments` per step.
 *
 * It writes only in a knowledge store view (ADR-0687, ADR-0708), without needing a commit: the view
 * is detached by design and harvest carries the change to the store as a document proposal. In any
 * other root it writes nothing and records no candidate.
 */
export async function applyReverseHeaderEdits(input: {
  context: { storage: FreshnessStorage; now(): Date };
  policy: DocumentFreshnessPolicy;
  /** Preparation inside a convergence batch cannot commit, so it writes nothing. */
  effects?: "prepare" | "apply" | undefined;
  maximumDocuments?: number;
  /** The comparison store, when the repository has one (ADR-0930). */
  comparisons?: DecisionComparisonStore | null;
}): Promise<{ appliedCount: number; remaining: boolean }> {
  const none = { appliedCount: 0, remaining: false };
  if (input.effects === "prepare") return none;
  const { storage } = input.context;
  const root = storage.paths.repositoryRoot;
  if ((await knowledgeStoreViewOf(root)) === null) return none;
  const web = readRelationWebStore(resolve(root, RELATION_WEB_STATE_PATH));
  if (web === null || web.observedRevision === null) return none;
  if (web.observedRevision !== (await checkoutHead(root)))
    return {
      appliedCount: 0,
      remaining: await onlyLervoCommitsSince(root, web.observedRevision),
    };
  const delegation = await loadConvergenceDelegation(root).catch(() => null);
  const roots = delegation?.delegation.canonicalRoots ?? [];
  if (delegation === null || delegation.delegation.state !== "active" || roots.length === 0)
    return none;
  const limit = input.maximumDocuments ?? MAXIMUM_REVERSE_HEADER_DOCUMENTS_PER_CYCLE;
  let attempts = 0;
  let appliedCount = 0;
  for (const candidate of await listFreshnessCandidates(root, "set_aside")) {
    if (candidate.state !== "verified" || candidate.mechanical?.kind !== "reverse_header") continue;
    if (attempts >= limit) return { appliedCount, remaining: true };
    attempts += 1;
    if (await settleReverseHeaderCandidate(input.context, candidate)) appliedCount += 1;
  }
  const candidates = await listFreshnessCandidates(root, "set_aside");
  const compared = comparedLines(root, input.comparisons, web, candidates);
  const proposed = proposedLines(
    candidates,
    await listFreshnessHolds(root, "set_aside"),
    input.context.now(),
  );
  const ownershipOf = await documentFreshnessOwnershipResolver(root);
  const oracle = filesystemDocumentFreshnessOracle(root);
  for (const document of [...web.documents.values()].sort((left, right) =>
    inOneOrder(left.path, right.path),
  )) {
    if (!pathWithinConvergenceRoots(document.path, roots)) continue;
    const declared = reverseHeaderDeclarations(web, document).filter(
      (declaration) => !proposed.has(declarationKey(document.path, declaration)),
    );
    const found = compared.get(document.path) ?? [];
    const declarations = [...declared, ...found];
    if (declarations.length === 0) continue;
    if (attempts >= limit) return { appliedCount, remaining: true };
    // Uncommitted edits belong to whoever is editing; the record waits until they settle.
    const source = await settledBytes(root, document.path);
    if (source === null) continue;
    const declaringHashes: Record<string, string> = {};
    for (const declaration of declarations) {
      const bytes = await settledBytes(root, declaration.by);
      if (bytes !== null) declaringHashes[declaration.by] = sha256(bytes);
    }
    if (declarations.some((declaration) => declaringHashes[declaration.by] === undefined)) continue;
    const now = input.context.now().toISOString();
    const candidate = reverseHeaderCandidate({
      documentPath: document.path,
      adr: document.adr,
      source: new Uint8Array(source),
      declarations,
      declaringHashes,
      compared: found.map((declaration) => declaration.by),
      documentOwnership: ownershipOf(document.path),
      policy: input.policy,
      oracle,
      detectedAt: now,
      now,
    });
    if (candidate === null) continue;
    attempts += 1;
    await writeFreshnessCandidate(root, candidate);
    if (await settleReverseHeaderCandidate(input.context, candidate)) appliedCount += 1;
  }
  return { appliedCount, remaining: false };
}
