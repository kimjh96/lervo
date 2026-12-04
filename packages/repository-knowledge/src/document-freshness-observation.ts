import { execFile } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { loadDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";

import { documentFreshnessDocumentOwnership } from "./document-freshness-classification.js";
import type {
  DocumentFreshnessFindingSource,
  DocumentFreshnessFindingV1,
  DocumentFreshnessOwnership,
  DocumentFreshnessPathChange,
  DocumentFreshnessPublicationGroup,
  DocumentFreshnessReference,
} from "./document-freshness-contract.js";
import {
  documentFreshnessFinding,
  type DocumentFreshnessFindingSuspicionInput,
} from "./document-freshness-finding.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import {
  queuedDocumentFreshnessSuspicions,
  type QueuedDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import { readDocumentFreshnessSuspicionSets } from "./document-freshness-suspicion-store.js";
import { readDocumentFreshnessAssessments } from "./document-freshness-assessment-store.js";
import { filesystemDocumentFreshnessOracle } from "./document-freshness-filesystem-oracle.js";
import { documentFreshnessPublicationGroup } from "./document-freshness-publication-group.js";
import { neverTrackedReferenceTargets } from "./document-freshness-reference-history.js";
import { recordDocumentLifecycle } from "./document-lifecycle-observation.js";
import {
  documentFreshnessReferences,
  freshnessReferenceMissing,
  markNeverTrackedReferences,
} from "./document-freshness-references.js";
import { gitDocumentStalenessPort } from "./document-staleness-git.js";
import { archiveScopes } from "./historical-documents.js";
import { observeToolGeneratedDocuments } from "./document-tool-ownership-observation.js";
import { sha256 } from "./integrity.js";
import { lintRepositoryKnowledge } from "./lint-query.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import { relationWebSuccessors } from "./relation-web-supersession.js";
import type { KnowledgeLintResult } from "./types.js";

const execute = promisify(execFile);
const MAXIMUM_FINDINGS = 256;
const MAXIMUM_TEXT_BYTES = 1024 * 1024;
const MAXIMUM_MISSING_TARGET_LOOKUPS = 32;
const findingCodes: ReadonlyMap<string, DocumentFreshnessFindingSource> = new Map([
  ["entrypoint_reference_missing", "entrypoint_reference_missing"],
  ["markdown_link_target_missing", "markdown_link_target_missing"],
]);
export interface DocumentFreshnessObservation {
  status: "observed" | "unavailable";
  currentRevision: string | null;
  /** ADR-0716: queued suspicions read from the suspicion queue, records excluded. */
  queuedSuspicions: number;
  findings: DocumentFreshnessFindingV1[];
  truncated: number;
}

async function git(root: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<string> {
  const { stdout } = await execute("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    timeout: 60_000,
    windowsHide: true,
  });
  return stdout;
}

async function renameTarget(
  root: string,
  path: string,
): Promise<{ deletedIn: string | null; renamedTo: string | null }> {
  try {
    const deletedIn = (
      await git(root, ["log", "-1", "--first-parent", "--format=%H", "--diff-filter=D", "--", path])
    ).trim();
    if (!/^[a-f0-9]{40,64}$/u.test(deletedIn)) return { deletedIn: null, renamedTo: null };
    const records = (
      await git(root, ["diff", "--name-status", "-z", "-M50%", `${deletedIn}^`, deletedIn])
    ).split("\0");
    for (let index = 0; index < records.length; index += 1) {
      const status = records[index]!;
      if (status.startsWith("R")) {
        const from = records[index + 1];
        const to = records[index + 2];
        index += 2;
        if (from === path && to !== undefined) return { deletedIn, renamedTo: to };
      } else if (status !== "") index += 1;
    }
    return { deletedIn, renamedTo: null };
  } catch {
    return { deletedIn: null, renamedTo: null };
  }
}

/**
 * ADR-0716: the paths a queued suspicion names, so the evidence carries the diff of the change that
 * raised it and nothing else: the changed path or directory a path reason names, the removed or
 * moved target, and a removed package's directory.
 */
function suspicionChangedPaths(queued: QueuedDocumentFreshnessSuspicion | undefined): string[] {
  const paths = new Set<string>();
  for (const reason of queued?.document.reasons ?? []) {
    const target = reason.target.startsWith("path:") ? reason.target.slice("path:".length) : null;
    // The named path, so a named directory expands to its changes between the two revisions.
    if (reason.reason === "path_changed") paths.add(target ?? reason.via ?? "");
    else if (reason.reason === "path_removed" || reason.reason === "moved_target")
      paths.add(target ?? "");
    else if (reason.reason === "package_removed" && reason.via !== null) paths.add(reason.via);
  }
  paths.delete("");
  return [...paths].sort();
}

async function connectedPathChanges(input: {
  root: string;
  head: string;
  queued: QueuedDocumentFreshnessSuspicion | undefined;
  missingTargets: readonly string[];
}): Promise<DocumentFreshnessPathChange[]> {
  const changes = new Map<string, DocumentFreshnessPathChange>();
  const verified = input.queued?.baseRevision ?? null;
  const after = input.queued?.headRevision ?? input.head;
  const changed = suspicionChangedPaths(input.queued);
  if (verified !== null && changed.length > 0) {
    const lookups = changed.flatMap((path) => [`${verified}:${path}`, `${after}:${path}`]);
    const objects = await gitDocumentStalenessPort(input.root).objectNames(lookups);
    for (const path of changed) {
      const before = objects.get(`${verified}:${path}`) ?? null;
      const afterObject = objects.get(`${after}:${path}`) ?? null;
      const removed = before !== null && afterObject === null;
      const rename = removed ? await renameTarget(input.root, path) : null;
      changes.set(path, {
        path,
        beforeHash: before === null ? null : sha256(before),
        afterHash: afterObject === null ? null : sha256(afterObject),
        disposition:
          before === null
            ? "added"
            : removed
              ? rename?.renamedTo
                ? "renamed"
                : "deleted"
              : "modified",
        renamedTo: rename?.renamedTo ?? null,
      });
    }
  }
  for (const path of input.missingTargets.slice(0, MAXIMUM_MISSING_TARGET_LOOKUPS)) {
    if (changes.has(path)) continue;
    const rename = await renameTarget(input.root, path);
    changes.set(path, {
      path,
      beforeHash: null,
      afterHash: null,
      disposition: rename.renamedTo === null ? "deleted" : "renamed",
      renamedTo: rename.renamedTo,
    });
  }
  return [...changes.values()];
}

/**
 * Superseded documents and their successors, from the relation web that describes HEAD. A web that
 * cannot be read or built gives none, as the other findings still stand without them.
 */
async function supersededDocuments(root: string): Promise<Map<string, string>> {
  try {
    return relationWebSuccessors(await readCurrentRelationWeb(root));
  } catch {
    return new Map();
  }
}

/** ADR-0716 section 5: queued suspicions by document; a record never reaches a provider. */
async function queuedLivingSuspicions(
  root: string,
  now: Date,
  recordRoots: readonly string[],
): Promise<Map<string, QueuedDocumentFreshnessSuspicion>> {
  const queued = new Map<string, QueuedDocumentFreshnessSuspicion>();
  const sets = await readDocumentFreshnessSuspicionSets(root);
  for (const item of queuedDocumentFreshnessSuspicions(sets, now))
    if (!documentFreshnessRecord(item.document.documentPath, recordRoots))
      queued.set(item.document.documentPath, item);
  return queued;
}

function suspicionInput(
  queued: QueuedDocumentFreshnessSuspicion | undefined,
): DocumentFreshnessFindingSuspicionInput | null {
  if (queued === undefined) return null;
  return {
    baseRevision: queued.baseRevision,
    reasons: queued.document.reasons.map((reason) => ({
      reason: reason.reason,
      target: reason.target,
      line: reason.line,
      via: reason.via,
    })),
  };
}

/** Whole-document ownership resolver for one repository, loaded once per observation. */
export async function documentFreshnessOwnershipResolver(
  repositoryRoot: string,
): Promise<(path: string) => DocumentFreshnessOwnership> {
  const policy = await loadRepositoryKnowledgePolicy(repositoryRoot);
  const taxonomy: DecisionTaxonomy | null = await loadDecisionTaxonomy(repositoryRoot).catch(
    () => null,
  );
  const roles = taxonomy?.documentPolicy.roles ?? [];
  return (path) =>
    documentFreshnessDocumentOwnership({
      documentPath: path,
      publicationRoot: policy.publicationRoot,
      roles,
    });
}

/**
 * Detection-side enrichment into freshness findings. ADR-0716: findings come from the suspicion
 * queue and from the link and entrypoint lint codes, in living documents only; the ADR-0464
 * staleness projection is no longer a source. The drift lint still runs in
 * `evaluate_and_record` mode for its own report, and this adds Git and reference facts.
 */
export async function observeDocumentFreshnessFindings(input: {
  repositoryRoot: string;
  now: Date;
  lint?: KnowledgeLintResult;
}): Promise<DocumentFreshnessObservation> {
  const root = resolve(input.repositoryRoot);
  let head: string;
  try {
    head = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  } catch {
    return {
      status: "unavailable",
      currentRevision: null,
      queuedSuspicions: 0,
      findings: [],
      truncated: 0,
    };
  }
  let lint = input.lint;
  if (lint === undefined) {
    lint = await lintRepositoryKnowledge(root, { documentStaleness: "evaluate_and_record" });
    // ADR-0562 shadow: the lifecycle records beside the reading; it never changes the findings.
    await recordDocumentLifecycle({ root, now: input.now }).catch(() => undefined);
  }
  const policy = await loadRepositoryKnowledgePolicy(root);
  const { recordRoots } = documentFreshnessPolicy(policy);
  const sources = new Map<string, Set<DocumentFreshnessFindingSource>>();
  // ADR-0716: a record is never suspect, notified, or sent to a provider.
  const add = (path: string, source: DocumentFreshnessFindingSource) => {
    if (!documentFreshnessRecord(path, recordRoots))
      sources.set(path, (sources.get(path) ?? new Set()).add(source));
  };
  const queued = await queuedLivingSuspicions(root, input.now, recordRoots);
  for (const path of queued.keys()) add(path, "document_suspect");
  for (const issue of lint.issues) {
    const source = findingCodes.get(issue.code);
    if (source !== undefined) add(issue.path, source);
  }
  const taxonomy: DecisionTaxonomy | null = await loadDecisionTaxonomy(root).catch(() => null);
  const scopes = archiveScopes(taxonomy);
  const rolePaths = new Set((taxonomy?.documentPolicy.roles ?? []).map((role) => role.path));
  const oracle = filesystemDocumentFreshnessOracle(root);
  const successors = await supersededDocuments(root);
  // ADR-0473: a repository tool owns these bytes, so no refresh is ever proposed for them.
  const toolGenerated = await observeToolGeneratedDocuments({
    repositoryRoot: root,
    paths: [...sources.keys()],
    roles: taxonomy?.documentPolicy.roles ?? [],
  });
  const paths = [...sources.keys()].filter((path) => !toolGenerated.has(path)).sort();
  // The first pass keeps only what a finding needs, never the document bodies.
  const documents: Array<{
    path: string;
    documentHash: string;
    publicationGroup: DocumentFreshnessPublicationGroup;
    references: DocumentFreshnessReference[];
  }> = [];
  for (const path of paths.slice(0, MAXIMUM_FINDINGS)) {
    const bytes = (() => {
      try {
        const stat = lstatSync(resolve(root, path));
        return stat.isFile() && stat.size <= MAXIMUM_TEXT_BYTES
          ? readFileSync(resolve(root, path))
          : null;
      } catch {
        return null;
      }
    })();
    if (bytes === null) continue;
    const content = bytes.toString("utf8");
    documents.push({
      path,
      documentHash: sha256(bytes),
      publicationGroup: documentFreshnessPublicationGroup({
        path,
        content,
        publicationRoot: policy.publicationRoot,
        archiveScopes: scopes,
        rolePaths,
      }),
      references: documentFreshnessReferences({ path, content, oracle }),
    });
  }
  // ADR-0558: one history lookup for every absent path mention in this observation.
  const neverTracked = await neverTrackedReferenceTargets({
    root,
    head,
    targets: documents.flatMap((document) =>
      document.references
        .filter((reference) => !reference.resolved && reference.kind === "path_mention")
        .map((reference) => reference.target),
    ),
  });
  const findings: DocumentFreshnessFindingV1[] = [];
  const assessments = queued.size === 0 ? [] : await readDocumentFreshnessAssessments(root);
  for (const document of documents) {
    const { path } = document;
    // A verified no-change assessment of these bytes after the suspicion answers it.
    const suspicion = queued.get(path);
    const answered =
      suspicion !== undefined &&
      assessments.some(
        ({ assessment }) =>
          assessment.documentPath === path &&
          assessment.documentHash === document.documentHash &&
          Date.parse(assessment.assessedAt) >= Date.parse(suspicion.occurredAt),
      );
    const open = answered ? undefined : suspicion;
    const documentSources = [...sources.get(path)!].filter(
      (source) => source !== "document_suspect" || open !== undefined,
    );
    if (documentSources.length === 0) continue;
    const references = markNeverTrackedReferences(document.references, neverTracked);
    const missingTargets = [
      ...new Set(references.filter(freshnessReferenceMissing).map((item) => item.target)),
    ].sort();
    const finding = documentFreshnessFinding({
      documentPath: path,
      documentHash: document.documentHash,
      currentRevision: head,
      suspicion: suspicionInput(open),
      sources: documentSources,
      connectedPathChanges: await connectedPathChanges({
        root,
        head,
        queued: open,
        missingTargets,
      }),
      references,
      publicationGroup: document.publicationGroup,
      supersededBy: successors.get(path) ?? null,
      detectedAt: input.now.toISOString(),
    });
    if (finding.reasons.length > 0 && finding.publicationGroup !== "historical")
      findings.push(finding);
  }
  return {
    status: "observed",
    currentRevision: head,
    queuedSuspicions: queued.size,
    findings,
    truncated: Math.max(0, paths.length - MAXIMUM_FINDINGS),
  };
}
