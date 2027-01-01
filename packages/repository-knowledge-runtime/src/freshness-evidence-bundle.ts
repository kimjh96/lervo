import { inOneOrder } from "@lervo/name-order-contract";
import {
  canonicalJson,
  compileFoundFreshnessEvidence,
  documentFreshnessGenerationInstruction,
  documentFreshnessFileListingInstruction,
  documentFreshnessListingInstruction,
  documentFreshnessWritingContract,
  freshnessReferenceMissing,
  loadRepositoryKnowledgePolicy,
  sha256,
  type DocumentFreshnessEvidenceItem,
  type DocumentFreshnessFindingV1,
  type DocumentFreshnessDependencyWitness,
} from "@lervo/repository-knowledge";

import { changeEvidenceText, fileListings, suppliedText } from "./freshness-changed-path-supply.js";
import { bundleCoverage, pathsWithoutEvidence } from "./freshness-evidence-coverage.js";
import type { FreshnessEvidenceGap } from "./freshness-evidence-gap.js";
import {
  evidenceByteBound,
  evidenceNeeds,
  EVIDENCE_BYTES_PER_PATH,
  freshnessEvidenceShare,
} from "./freshness-evidence-share.js";
import {
  expandFreshnessPathChanges,
  type FreshnessDirectoryWitness,
  type FreshnessFolders,
} from "./freshness-directory-evidence.js";
import { freshnessListingText } from "./freshness-directory-listing.js";
import { freshnessFindingDocument } from "./freshness-document-anchors.js";
import type { FreshnessDocumentSection } from "./freshness-document-window.js";
import type { FreshnessFileListing } from "./freshness-file-listing.js";
import { freshnessBlob } from "./freshness-git-evidence.js";
import { deletedPathEvidence } from "./freshness-deleted-path-evidence.js";
import { freshnessNameRemoval, type FreshnessNameRemoval } from "./freshness-name-removal.js";
import { freshnessRelatedDocuments } from "./freshness-related-documents.js";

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
    /**
     * Additive (ADR-1218): one question cannot carry the change whole, so this list tells of it, and
     * `diff` is null.
     */
    listing?: FreshnessFileListing;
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

function findingReasons(
  finding: DocumentFreshnessFindingV1,
): Pick<FreshnessEvidenceBundleV1, "reasons" | "suspicions"> {
  return { reasons: finding.reasons, suspicions: finding.suspicions ?? [] };
}

/** ADR-1100: a file that moved to where the policy leaves files out is gone, and no more is said. */
function foundRenames(
  expanded: Awaited<ReturnType<typeof expandFreshnessPathChanges>>,
  isFound: (path: string) => boolean,
): typeof expanded {
  const changes = expanded.changes.map((change) =>
    change.renamedTo === null || isFound(change.renamedTo)
      ? change
      : { ...change, renamedTo: null, afterHash: null, disposition: "deleted" as const },
  );
  return { ...expanded, changes };
}

/** What an earlier answer to the question said it lacked. */
const lackedBefore = (regeneration: FreshnessRegenerationEvidence | undefined) =>
  (regeneration?.items ?? []).map(({ reason }) => reason).join("\n");

/** The changes behind the finding, read with what the document and an earlier answer say. */
const observedChanges = (input: Parameters<typeof buildFreshnessEvidenceBundle>[0]) =>
  expandFreshnessPathChanges({
    ...input,
    documentText: input.content.toString("utf8"),
    lacked: lackedBefore(input.regeneration),
  });

const byPathThenHash = (
  left: DocumentFreshnessEvidenceItem,
  right: DocumentFreshnessEvidenceItem,
): number =>
  left.path === right.path ? inOneOrder(left.hash, right.hash) : inOneOrder(left.path, right.path);

/** The fixed instruction, with how to read each kind of list that the bundle has. */
function bundleInstructions(
  directories: readonly FreshnessDirectoryWitness[],
  changedPaths: FreshnessEvidenceBundleV1["changedPaths"],
): string {
  return [
    documentFreshnessGenerationInstruction,
    ...(directories.some(({ listing }) => listing !== undefined)
      ? [documentFreshnessListingInstruction]
      : []),
    ...(changedPaths.some(({ listing }) => listing !== undefined)
      ? [documentFreshnessFileListingInstruction]
      : []),
  ].join(" ");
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
 * Builds the bundle from committed bytes at the finding's revisions. The returned evidence items
 * carry the text factual tokens are matched against; the bundle itself goes to CAS before the call.
 * A changed path's diff is whole while all of them fit the evidence bytes together. When they do
 * not, the largest fall back to excerpts, cut to one level, so every path keeps an item (ADR-1119).
 * A document
 * over `maximumDocumentBytes` is windowed to the sections of the lines its finding names.
 */
export async function buildFreshnessEvidenceBundle(input: {
  repositoryRoot: string;
  finding: DocumentFreshnessFindingV1;
  content: Buffer;
  cursor?: string;
  /** ADR-1134: defaults to folders told whole when one question carries them. */
  folders?: FreshnessFolders;
  regeneration?: FreshnessRegenerationEvidence;
  /** Defaults to 80 KiB, and more for more than 20 changed paths and removed names. */
  maximumEvidenceBytes?: number;
  /** Defaults to no bound: the whole document. */
  maximumDocumentBytes?: number;
  /** ADR-1218: a file with a larger change is told by a list. Defaults to no bound: none is. */
  maximumFileBytes?: number;
}): Promise<{ bundle: FreshnessEvidenceBundleV1; evidence: DocumentFreshnessEvidenceItem[] }> {
  const { repositoryRoot: root, finding } = input;
  const blob = (path: string, revision = finding.currentRevision) =>
    freshnessBlob(root, revision, path);
  const isFound = compileFoundFreshnessEvidence(await loadRepositoryKnowledgePolicy(root));
  const expanded = foundRenames(await observedChanges(input), isFound);
  let evidenceBytes = 0;
  let truncated = expanded.directories.some((item) => item.omitted > 0) || expanded.gaps.length > 0;
  const statedNames = finding.removedNames ?? [];
  const maximumEvidenceBytes =
    input.maximumEvidenceBytes ?? evidenceByteBound(expanded.changes.length + statedNames.length);
  const document = freshnessFindingDocument(finding, input.content, input.maximumDocumentBytes);
  const listingOf = fileListings(input, document.text, lackedBefore(input.regeneration));
  const { wholeDiffs, listings, needs } = await evidenceNeeds(
    root,
    finding,
    expanded.changes,
    listingOf,
  );
  /** The bytes one item may take now while every item not yet read keeps what it needs. */
  const share = (need: number) =>
    freshnessEvidenceShare(need, needs, maximumEvidenceBytes - evidenceBytes);
  const evidence = new Map<string, DocumentFreshnessEvidenceItem>();
  const addEvidence = (path: string, hash: string, text: string, maximumBytes: number) => {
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
  // ADR-1134: a list is evidence of its folder, so an answer can cite what it shows.
  for (const { path, listing } of expanded.directories)
    if (listing !== undefined) {
      const text = freshnessListingText(path, listing);
      addEvidence(path, sha256(text), text, Number.POSITIVE_INFINITY);
    }
  const changedPaths: FreshnessEvidenceBundleV1["changedPaths"] = [];
  const deletedPaths: FreshnessEvidenceBundleV1["deletedPaths"] = [];
  const replacementPaths = new Set<string>();
  // ADR-1134: a list already says where the files of its folder went, so no document is asked for.
  const listed = expanded.directories.flatMap(({ path, listing }) =>
    listing === undefined ? [] : [`${path}/`],
  );
  const targetSymbols = symbolsByTarget(finding);
  for (const change of expanded.changes) {
    const pathShare = share(needs.shift()!);
    const isListed = listed.some((folder) => change.path.startsWith(folder));
    const current = change.renamedTo ?? change.path;
    const currentBytes = change.disposition === "deleted" ? null : await blob(current);
    if (
      change.disposition === "modified" ||
      change.disposition === "renamed" ||
      change.disposition === "added"
    ) {
      const listing = listings.get(change);
      const text = suppliedText(listing, {
        whole: wholeDiffs.get(change) ?? null,
        change,
        currentBytes,
        symbols: targetSymbols.get(change.path) ?? [],
        maximumBytes: pathShare,
      });
      if (text.truncated) truncated = true;
      let { diff, excerpts } = text;
      if (currentBytes !== null) {
        if (change.renamedTo !== null && !isListed) replacementPaths.add(change.renamedTo);
        if (
          !addEvidence(
            current,
            sha256(currentBytes),
            changeEvidenceText(current, { diff, excerpts, listing }),
            pathShare,
          )
        ) {
          diff = null;
          excerpts = [];
        }
      }
      changedPaths.push({ ...change, diff, excerpts, ...(listing && { listing }) });
      if (change.disposition !== "renamed") continue;
    }
    const deleted = await deletedPathEvidence({
      ...{ root, finding, change, isFound, addEvidence },
      symbols: targetSymbols.get(change.path) ?? [],
      ownBytes: () => Math.max(pathShare, share(EVIDENCE_BYTES_PER_PATH)),
      // A replacement takes nothing that the paths not yet read need.
      replacementBytes: () => share(EVIDENCE_BYTES_PER_PATH),
    });
    deletedPaths.push(deleted.entry);
    if (!isListed) for (const path of deleted.replacementPaths) replacementPaths.add(path);
  }
  const withoutEvidence = {
    paths: pathsWithoutEvidence(expanded.changes, evidence.values()),
    names: [] as string[],
  };
  const removedNames: FreshnessNameRemoval[] = [];
  for (const stated of statedNames) {
    const nameShare = share(needs.shift()!);
    const removal = await freshnessNameRemoval(
      root,
      finding.currentRevision,
      stated,
      nameShare,
      isFound,
    );
    if (removal.truncated) truncated = true;
    if (!addEvidence(stated.heldIn, removal.hash, removal.text, nameShare))
      withoutEvidence.names.push(stated.name);
    removedNames.push(removal.entry);
  }
  const relatedDocuments = await freshnessRelatedDocuments(
    root,
    finding,
    replacementPaths,
    isFound,
    (path, hash, text) => addEvidence(path, hash, text, maximumEvidenceBytes - evidenceBytes),
  );
  const items = [...evidence.values()].sort(byPathThenHash);
  const bundle: FreshnessEvidenceBundleV1 = {
    schemaVersion: 1,
    kind: "document_freshness.evidence_bundle",
    document,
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
    instructions: bundleInstructions(expanded.directories, changedPaths),
    ...(input.regeneration === undefined ? {} : { regeneration: input.regeneration }),
  };
  return { bundle, evidence: items };
}

export function freshnessBundleBytes(bundle: FreshnessEvidenceBundleV1): string {
  return canonicalJson(bundle);
}
