import {
  canonicalJson,
  documentFreshnessGenerationInstruction,
  documentFreshnessWritingContract,
  freshnessReferenceMissing,
  sha256,
  type DocumentFreshnessEvidenceItem,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessDependencyWitness,
} from "@lervo/repository-knowledge";

import {
  expandFreshnessPathChanges,
  type FreshnessDirectoryWitness,
} from "./freshness-directory-evidence.js";
import { freshnessFindingDocument } from "./freshness-document-anchors.js";
import type { FreshnessDocumentSection } from "./freshness-document-window.js";
import {
  freshnessBlob,
  freshnessExcerpt,
  freshnessGitOrEmpty as git,
} from "./freshness-git-evidence.js";
import {
  FRESHNESS_MAXIMUM_REPLACEMENTS,
  freshnessBasenameReplacements,
  freshnessSymbolReplacements,
} from "./freshness-replacement-search.js";

const MAXIMUM_DIFF_BYTES = 16 * 1024;
const MAXIMUM_TOTAL_EVIDENCE_BYTES = 64 * 1024;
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

function findingReasons(
  finding: DocumentFreshnessFindingV1,
): Pick<FreshnessEvidenceBundleV1, "reasons" | "suspicions"> {
  return { reasons: finding.reasons, suspicions: finding.suspicions ?? [] };
}

/** `lines` without its last lines while `prefix` and the kept lines are over `maximumBytes`. */
function fitLines(prefix: string, lines: readonly string[], maximumBytes: number): string[] {
  const kept = [...lines];
  while (kept.length > 0 && Buffer.byteLength([prefix, ...kept].join("\n")) > maximumBytes)
    kept.pop();
  return kept;
}

/** The symbols the document attaches to each reference target. */
function symbolsByTarget(finding: DocumentFreshnessFindingV1): Map<string, string[]> {
  const symbols = new Map<string, string[]>();
  for (const reference of finding.references)
    if (reference.symbol !== null)
      symbols.set(reference.target, [...(symbols.get(reference.target) ?? []), reference.symbol]);
  return symbols;
}

/**
 * A changed path's diff when it fits both the per-path diff bound and `maximumBytes`; otherwise
 * the excerpts around `symbols` in its current bytes, without their last lines while over
 * `maximumBytes`. `truncated` reports a diff or excerpt that did not fit.
 */
async function changedPathText(input: {
  root: string;
  finding: DocumentFreshnessFindingV1;
  change: Pick<FreshnessEvidenceBundleV1["changedPaths"][number], "path" | "renamedTo">;
  currentBytes: Buffer | null;
  symbols: readonly string[];
  maximumBytes: number;
}): Promise<{ diff: string | null; excerpts: string[]; truncated: boolean }> {
  const { finding, change } = input;
  const current = change.renamedTo ?? change.path;
  const renamed = change.renamedTo === null ? [] : [change.renamedTo];
  let truncated = false;
  if (finding.verifiedRevision !== null) {
    const raw = await git(input.root, [
      "diff",
      "--no-color",
      "-M50%",
      "--unified=3",
      finding.verifiedRevision,
      finding.currentRevision,
      "--",
      change.path,
      ...renamed,
    ]);
    const bytes = Buffer.byteLength([current, raw].join("\n"));
    if (bytes <= MAXIMUM_DIFF_BYTES && bytes <= input.maximumBytes)
      return { diff: raw, excerpts: [], truncated: false };
    truncated = true;
  }
  if (input.currentBytes === null) return { diff: null, excerpts: [], truncated };
  const all = freshnessExcerpt(input.currentBytes.toString("utf8"), [...input.symbols, ...renamed]);
  const excerpts = fitLines(`${current}\n`, all, input.maximumBytes);
  return { diff: null, excerpts, truncated: truncated || excerpts.length < all.length };
}

/** Whether every changed path and every listed directory entry kept an evidence item. */
function bundleCoverage(
  expanded: Awaited<ReturnType<typeof expandFreshnessPathChanges>>,
  items: readonly DocumentFreshnessEvidenceItem[],
): FreshnessEvidenceBundleV1["coverage"] {
  return {
    status: expanded.unavailable
      ? "unavailable"
      : items.length === 0 ||
          expanded.changes.some(
            (change) => !items.some((item) => item.path === (change.renamedTo ?? change.path)),
          ) ||
          expanded.directories.some((directory) => directory.omitted > 0)
        ? "incomplete"
        : "ready",
    selectedCount: items.length,
    omittedCount: expanded.directories.reduce((sum, directory) => sum + directory.omitted, 0),
    nextCursor:
      expanded.directories.find((directory) => directory.nextCursor !== null)?.nextCursor ?? null,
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
  /** Defaults to 64 KiB. */
  maximumEvidenceBytes?: number;
  /** Defaults to no bound: the whole document. */
  maximumDocumentBytes?: number;
}): Promise<{ bundle: FreshnessEvidenceBundleV1; evidence: DocumentFreshnessEvidenceItem[] }> {
  const root = input.repositoryRoot;
  const { finding } = input;
  const blob = (path: string, revision = finding.currentRevision) =>
    freshnessBlob(root, revision, path);
  const expanded = await expandFreshnessPathChanges(input);
  const maximumEvidenceBytes = input.maximumEvidenceBytes ?? MAXIMUM_TOTAL_EVIDENCE_BYTES;
  let evidenceBytes = 0;
  let truncated = expanded.directories.some((item) => item.omitted > 0) || expanded.unavailable;
  let pathsLeft = expanded.changes.length;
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
    const deletedIn = (
      await git(root, [
        "log",
        "-1",
        "--first-parent",
        "--format=%H",
        "--diff-filter=D",
        "--",
        change.path,
      ])
    ).trim();
    const lastRevision = /^[a-f0-9]{40,64}$/u.test(deletedIn)
      ? `${deletedIn}^`
      : finding.verifiedRevision;
    const lastBytes = lastRevision === null ? null : await blob(change.path, lastRevision);
    addEvidence(
      change.path,
      lastBytes === null ? sha256(`deleted\0${change.path}\0${deletedIn}`) : sha256(lastBytes),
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
  for (const path of relatedPaths(finding)) await addRelated(path, [finding.documentPath]);
  for (const replacement of [...replacementPaths].sort()) {
    const output = await git(root, [
      "grep",
      "-l",
      "-I",
      "-F",
      "-e",
      replacement,
      "HEAD",
      "--",
      "*.md",
    ]);
    for (const line of output.split("\n").slice(0, 8))
      if (line.startsWith("HEAD:")) await addRelated(line.slice("HEAD:".length), [replacement]);
  }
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
    relatedDocuments,
    evidence: items.map((item) => ({ path: item.path, hash: item.hash })),
    evidenceTruncated: truncated,
    directories: expanded.directories,
    coverage: bundleCoverage(expanded, items),
    writingContract: documentFreshnessWritingContract(),
    instructions: documentFreshnessGenerationInstruction,
    ...(input.regeneration === undefined ? {} : { regeneration: input.regeneration }),
  };
  return { bundle, evidence: items };
}

export function freshnessBundleBytes(bundle: FreshnessEvidenceBundleV1): string {
  return canonicalJson(bundle);
}
