import {
  canonicalJson,
  documentFreshnessGenerationInstruction,
  documentFreshnessWritingContract,
  freshnessEvidenceFileAllowed,
  freshnessReferenceMissing,
  sha256,
  type DocumentFreshnessEvidenceItem,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessDependencyWitness,
} from "@lervo/repository-knowledge";

import { changedPathText } from "./freshness-changed-path-text.js";
import type { FreshnessEvidenceGap } from "./freshness-evidence-gap.js";
import {
  expandFreshnessPathChanges,
  type FreshnessDirectoryWitness,
} from "./freshness-directory-evidence.js";
import { freshnessFindingDocument } from "./freshness-document-anchors.js";
import type { FreshnessDocumentSection } from "./freshness-document-window.js";
import {
  freshnessBlob,
  freshnessDeletedPath,
  freshnessExcerpt,
  freshnessGitOrEmpty as git,
} from "./freshness-git-evidence.js";
import { freshnessNameRemoval, type FreshnessNameRemoval } from "./freshness-name-removal.js";
import {
  FRESHNESS_MAXIMUM_REPLACEMENTS,
  freshnessBasenameReplacements,
  freshnessSymbolReplacements,
} from "./freshness-replacement-search.js";

/** The evidence bytes one bundle always has room for. */
const MINIMUM_TOTAL_EVIDENCE_BYTES = 64 * 1024;
/**
 * ADR-1070: what each changed path and removed name adds room for once 16 of them share the
 * minimum, so a path among many keeps the evidence it would have among 16 and pages carry the rest.
 */
const EVIDENCE_BYTES_PER_PATH = 4 * 1024;
const evidenceByteBound = (items: number) =>
  Math.max(MINIMUM_TOTAL_EVIDENCE_BYTES, items * EVIDENCE_BYTES_PER_PATH);
const MAXIMUM_RELATED_DOCUMENTS = 3;

/**
 * The provider's only input (ADR-0463): the stale document, bounded evidence for every changed or
 * deleted connected path, at most three related documents, the writing contract, and the fixed
 * instruction. It never carries absolute paths, event history, or credentials.
 */
export interface FreshnessEvidenceBundleV1 {
  schemaVersion: 1;
  dependencyWitness?: DocumentFreshnessDependencyWitness;
  kind: "document_freshness.evidence_bundle";
  /**
   * `hash` is the whole document's. Additive: with `sections`, `text` holds only those line ranges,
   * separated by `[lines omitted]` lines; without it, `text` is the whole document.
   */
  document: { path: string; hash: string; text: string; sections?: FreshnessDocumentSection[] };
  reasons: DocumentFreshnessFindingV1["reasons"];
  /** ADR-0716: the relation suspicions behind the finding, without document text. */
  suspicions: NonNullable<DocumentFreshnessFindingV1["suspicions"]>;
  unresolvedReferences: Array<{ line: number; target: string; symbol: string | null }>;
  changedPaths: Array<{
    path: string;
    beforeHash: string | null;
    afterHash: string | null;
    disposition: string;
    renamedTo: string | null;
    diff: string | null;
    excerpts: string[];
    /**
     * Additive (ADR-0790): present on a page that carries one piece of a diff over a request
     * alone; `diff` is then that piece, and other pages carry the rest.
     */
    diffPart?: { number: number; count: number };
  }>;
  deletedPaths: Array<{
    path: string;
    lastRevision: string | null;
    deletedInCommit: string | null;
    replacements: Array<{ path: string; hash: string; reason: string; excerpt: string }>;
  }>;
  /** Additive (ADR-1066): the removed code names the document states, with what removed them. */
  removedNames?: FreshnessNameRemoval[];
  /**
   * Additive (ADR-1066): the changed paths and removed names without an evidence item of their
   * own. The path alone does not tell: one item may stand for another question about that path.
   */
  withoutEvidence?: { paths: string[]; names: string[] };
  relatedDocuments: Array<{ path: string; hash: string; excerpt: string }>;
  /** Every `{ path, hash }` a claim may cite. */
  evidence: Array<{ path: string; hash: string }>;
  evidenceTruncated: boolean;
  directories: FreshnessDirectoryWitness[];
  coverage: {
    status: "ready" | "incomplete" | "unavailable";
    selectedCount: number;
    omittedCount: number;
    nextCursor: string | null;
    /** Additive (ADR-1070): what `unavailable` stands on, by reason and path. */
    gaps?: FreshnessEvidenceGap[];
  };
  writingContract: { writingPolicyId: string; contractHash: string };
  instructions: string;
  /** Additive (ADR-0561): why the previous candidate for this finding failed, for regeneration. */
  regeneration?: FreshnessRegenerationEvidence;
  /**
   * Additive (ADR-0754): present on one page of a request split by changed path. The page carries
   * only its paths and their evidence; the bundle in CAS that the candidate names carries all.
   */
  page?: { number: number; count: number };
}

/**
 * Evidence from a failed earlier candidate: the reviewer's reasons for each contested hunk, or the
 * explanation of an answer that could not determine the value. Reasons are reviewer prose kept in
 * CAS like the rest of the bundle; they never enter events.
 */
export interface FreshnessRegenerationEvidence {
  predecessorCandidateId: string;
  failure: "cross_check_disagreement" | "evidence_undetermined";
  items: Array<{ before: string | null; after: string | null; reason: string }>;
}

/**
 * The documents a finding cites: its successor, and the documents its ADR-0716 relation
 * suspicions name, such as the superseding record.
 */
function relatedPaths(finding: DocumentFreshnessFindingV1): string[] {
  const paths = finding.supersededBy === null ? [] : [finding.supersededBy];
  for (const suspicion of finding.suspicions ?? [])
    for (const path of [suspicion.target.replace(/^path:/u, ""), suspicion.via])
      if (path !== null && /\.mdx?$/iu.test(path) && !paths.includes(path)) paths.push(path);
  return paths;
}

/** Related documents, best first: those the finding cites, then those that name a replacement. */
async function relatedCandidates(
  root: string,
  finding: DocumentFreshnessFindingV1,
  replacementPaths: ReadonlySet<string>,
): Promise<Array<{ path: string; needle: string }>> {
  const candidates = relatedPaths(finding).map((path) => ({ path, needle: finding.documentPath }));
  for (const needle of [...replacementPaths].sort()) {
    const output = await git(root, ["grep", "-l", "-I", "-F", "-e", needle, "HEAD", "--", "*.md"]);
    for (const line of output.split("\n").slice(0, 8))
      if (line.startsWith("HEAD:")) candidates.push({ path: line.slice("HEAD:".length), needle });
  }
  return candidates;
}

function findingReasons(
  finding: DocumentFreshnessFindingV1,
): Pick<FreshnessEvidenceBundleV1, "reasons" | "suspicions"> {
  return { reasons: finding.reasons, suspicions: finding.suspicions ?? [] };
}

/** The symbols the document attaches to each reference target. */
function symbolsByTarget(finding: DocumentFreshnessFindingV1): Map<string, string[]> {
  const symbols = new Map<string, string[]>();
  for (const reference of finding.references)
    if (reference.symbol !== null)
      symbols.set(reference.target, [...(symbols.get(reference.target) ?? []), reference.symbol]);
  return symbols;
}

/** Whether every changed path, removed name, and listed directory entry kept an evidence item. */
function bundleCoverage(
  documentPath: string,
  expanded: Awaited<ReturnType<typeof expandFreshnessPathChanges>>,
  items: readonly DocumentFreshnessEvidenceItem[],
  { paths, names }: NonNullable<FreshnessEvidenceBundleV1["withoutEvidence"]>,
): FreshnessEvidenceBundleV1["coverage"] {
  const gaps: FreshnessEvidenceGap[] = [
    ...(freshnessEvidenceFileAllowed(documentPath)
      ? []
      : [{ reason: "document_not_readable" as const, path: documentPath }]),
    ...expanded.gaps,
  ];
  return {
    status:
      gaps.length > 0
        ? "unavailable"
        : items.length === 0 ||
            paths.length + names.length > 0 ||
            expanded.directories.some((directory) => directory.omitted > 0)
          ? "incomplete"
          : "ready",
    selectedCount: items.length,
    omittedCount: expanded.directories.reduce((sum, directory) => sum + directory.omitted, 0),
    nextCursor:
      expanded.directories.find((directory) => directory.nextCursor !== null)?.nextCursor ?? null,
    ...(gaps.length === 0 ? {} : { gaps }),
  };
}

/**
 * Builds the bundle from committed bytes at the finding's revisions. The returned evidence items
 * carry the text factual tokens are matched against; the bundle itself goes to CAS before the call.
 * Each changed path gets an equal share of the evidence bytes still free when it is read, so every
 * path keeps an item: a diff over its share falls back to excerpts, cut to the share. A document
 * over `maximumDocumentBytes` is windowed to the sections of the lines its finding names.
 */
export async function buildFreshnessEvidenceBundle(input: {
  repositoryRoot: string;
  finding: DocumentFreshnessFindingV1;
  content: Buffer;
  cursor?: string;
  regeneration?: FreshnessRegenerationEvidence;
  /** Defaults to 64 KiB, and more for more than 16 changed paths and removed names. */
  maximumEvidenceBytes?: number;
  /** Defaults to no bound: the whole document. */
  maximumDocumentBytes?: number;
}): Promise<{ bundle: FreshnessEvidenceBundleV1; evidence: DocumentFreshnessEvidenceItem[] }> {
  const root = input.repositoryRoot;
  const { finding } = input;
  const blob = (path: string, revision = finding.currentRevision) =>
    freshnessBlob(root, revision, path);
  const expanded = await expandFreshnessPathChanges(input);
  let evidenceBytes = 0;
  let truncated = expanded.directories.some((item) => item.omitted > 0) || expanded.gaps.length > 0;
  const statedNames = finding.removedNames ?? [];
  let pathsLeft = expanded.changes.length + statedNames.length;
  const maximumEvidenceBytes = input.maximumEvidenceBytes ?? evidenceByteBound(pathsLeft);
  /** The bytes one item may take now while every path not yet read keeps an equal share. */
  const share = (competing = pathsLeft) =>
    Math.floor((maximumEvidenceBytes - evidenceBytes) / Math.max(1, competing));
  const evidence = new Map<string, DocumentFreshnessEvidenceItem>();
  const addEvidence = (path: string, hash: string, text: string, maximumBytes = share()) => {
    const bytes = Buffer.byteLength(text);
    if (bytes > maximumBytes) {
      truncated = true;
      return false;
    }
    evidenceBytes += bytes;
    const key = `${path}\0${hash}`;
    const existing = evidence.get(key);
    evidence.set(key, {
      path,
      hash,
      text: existing === undefined ? text : `${existing.text}\n${text}`,
    });
    return true;
  };
  const changedPaths: FreshnessEvidenceBundleV1["changedPaths"] = [];
  const deletedPaths: FreshnessEvidenceBundleV1["deletedPaths"] = [];
  const replacementPaths = new Set<string>();
  const targetSymbols = symbolsByTarget(finding);
  for (const change of expanded.changes) {
    const pathShare = share();
    pathsLeft -= 1;
    const current = change.renamedTo ?? change.path;
    const currentBytes = change.disposition === "deleted" ? null : await blob(current);
    if (
      change.disposition === "modified" ||
      change.disposition === "renamed" ||
      change.disposition === "added"
    ) {
      const text = await changedPathText({
        root,
        finding,
        change,
        currentBytes,
        symbols: targetSymbols.get(change.path) ?? [],
        maximumBytes: pathShare,
      });
      if (text.truncated) truncated = true;
      let { diff, excerpts } = text;
      if (currentBytes !== null) {
        if (change.renamedTo !== null) replacementPaths.add(change.renamedTo);
        if (
          !addEvidence(
            current,
            sha256(currentBytes),
            [current, diff ?? "", ...excerpts].join("\n"),
            pathShare,
          )
        ) {
          diff = null;
          excerpts = [];
        }
      }
      changedPaths.push({ ...change, diff, excerpts });
      if (change.disposition !== "renamed") continue;
    }
    const { deletedIn, lastRevision, hash } = await freshnessDeletedPath(
      root,
      change.path,
      finding.verifiedRevision,
    );
    addEvidence(
      change.path,
      hash,
      `${change.path} no longer exists at ${finding.currentRevision}${deletedIn === "" ? "" : `; deleted in ${deletedIn}`}.`,
      Math.max(pathShare, share()),
    );
    const replacements: FreshnessEvidenceBundleV1["deletedPaths"][number]["replacements"] = [];
    const symbols = targetSymbols.get(change.path) ?? [];
    // Each replacement carries a bounded excerpt of its current bytes, the text factual tokens
    // are matched against, around the symbols the document attached to the deleted path.
    const pushReplacement = async (path: string, reason: string) => {
      if (replacements.some((item) => item.path === path)) return;
      const bytes = await blob(path);
      if (bytes === null) return;
      const hash = sha256(bytes);
      const excerpt = freshnessExcerpt(bytes.toString("utf8"), symbols).join("\n");
      // A replacement competes with the paths not yet read for the free evidence bytes.
      if (addEvidence(path, hash, `${path}\n${excerpt}`, share(pathsLeft + 1))) {
        replacements.push({ path, hash, reason, excerpt });
        replacementPaths.add(path);
      }
    };
    if (change.renamedTo !== null) await pushReplacement(change.renamedTo, "git_rename");
    for (const hit of await freshnessSymbolReplacements(root, symbols))
      await pushReplacement(hit.path, "symbol_definition");
    for (const path of await freshnessBasenameReplacements(root, change.path))
      await pushReplacement(path, "same_basename");
    deletedPaths.push({
      path: change.path,
      lastRevision,
      deletedInCommit: deletedIn === "" ? null : deletedIn,
      replacements: replacements.slice(0, FRESHNESS_MAXIMUM_REPLACEMENTS),
    });
  }
  const covered = new Set([...evidence.values()].map((item) => item.path));
  const withoutEvidence = {
    paths: expanded.changes
      .map((change) => change.renamedTo ?? change.path)
      .filter((path) => !covered.has(path)),
    names: [] as string[],
  };
  const removedNames: FreshnessNameRemoval[] = [];
  for (const stated of statedNames) {
    const removal = await freshnessNameRemoval(root, finding.currentRevision, stated, share());
    pathsLeft -= 1;
    if (removal.truncated) truncated = true;
    if (!addEvidence(stated.heldIn, removal.hash, removal.text, share(pathsLeft + 1)))
      withoutEvidence.names.push(stated.name);
    removedNames.push(removal.entry);
  }
  const relatedDocuments: FreshnessEvidenceBundleV1["relatedDocuments"] = [];
  const addRelated = async (path: string, needles: readonly string[]) => {
    if (relatedDocuments.length >= MAXIMUM_RELATED_DOCUMENTS || path === finding.documentPath)
      return;
    if (relatedDocuments.some((item) => item.path === path)) return;
    const bytes = await blob(path);
    if (bytes === null) return;
    const excerpt = freshnessExcerpt(bytes.toString("utf8"), needles).slice(0, 10).join("\n");
    const hash = sha256(bytes);
    if (addEvidence(path, hash, `${path}\n${excerpt}`))
      relatedDocuments.push({ path, hash, excerpt });
  };
  for (const { path, needle } of await relatedCandidates(root, finding, replacementPaths))
    await addRelated(path, [needle]);
  const items = [...evidence.values()].sort((left, right) =>
    left.path === right.path
      ? left.hash.localeCompare(right.hash)
      : left.path.localeCompare(right.path),
  );
  const bundle: FreshnessEvidenceBundleV1 = {
    schemaVersion: 1,
    kind: "document_freshness.evidence_bundle",
    document: freshnessFindingDocument(finding, input.content, input.maximumDocumentBytes),
    ...findingReasons(finding),
    unresolvedReferences: finding.references.filter(freshnessReferenceMissing).map((reference) => ({
      line: reference.line,
      target: reference.target,
      symbol: reference.symbol,
    })),
    changedPaths,
    deletedPaths,
    ...(removedNames.length === 0 ? {} : { removedNames }),
    ...(withoutEvidence.paths.length + withoutEvidence.names.length === 0
      ? {}
      : { withoutEvidence }),
    relatedDocuments,
    evidence: items.map((item) => ({ path: item.path, hash: item.hash })),
    evidenceTruncated: truncated,
    directories: expanded.directories,
    coverage: bundleCoverage(finding.documentPath, expanded, items, withoutEvidence),
    writingContract: documentFreshnessWritingContract(),
    instructions: documentFreshnessGenerationInstruction,
    ...(input.regeneration === undefined ? {} : { regeneration: input.regeneration }),
  };
  return { bundle, evidence: items };
}

export function freshnessBundleBytes(bundle: FreshnessEvidenceBundleV1): string {
  return canonicalJson(bundle);
}
