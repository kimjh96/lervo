import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";

import { gitBlobNames } from "./git-blob-name.js";
import {
  observeRemovedCodeNames,
  statedRemovedNames,
  type DocumentCodeNameHealth,
} from "./document-code-names.js";
import {
  askableFinding,
  type GivenUpFreshnessQuestion,
} from "./document-freshness-askable-question.js";
import { documentFreshnessFindingAnswered } from "./document-freshness-assessment.js";
import { documentFreshnessDocumentOwnership } from "./document-freshness-classification.js";
import type {
  DocumentFreshnessFindingSource,
  DocumentFreshnessFindingV1,
  DocumentFreshnessOwnership,
  DocumentFreshnessPublicationGroup,
  DocumentFreshnessReference,
  DocumentFreshnessRemovedName,
} from "./document-freshness-contract.js";
import { documentFreshnessFinding } from "./document-freshness-finding.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { connectedPathChanges, suspicionNamedObjects } from "./document-freshness-path-changes.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import {
  queuedLivingSuspicions,
  type DocumentFreshnessQueueHealth,
  suspicionInput,
} from "./document-freshness-queued-findings.js";
import {
  joinedSuspicion,
  openSuspicions,
  raisedRevisions,
  type RaisedRevisions,
} from "./document-freshness-joined-suspicion.js";
import {
  answeredCodeNames,
  answeredQuestions,
  readSettledFreshnessAnswers,
} from "./document-freshness-assessment-store.js";
import { filesystemDocumentFreshnessOracle } from "./document-freshness-filesystem-oracle.js";
import { documentFreshnessPublicationGroup } from "./document-freshness-publication-group.js";
import { residentGit } from "./document-freshness-resident-git.js";
import { neverTrackedReferenceTargets } from "./document-freshness-reference-history.js";
import { recordDocumentLifecycle } from "./document-lifecycle-observation.js";
import {
  documentFreshnessReferences,
  freshnessReferenceHistoryTargets,
  freshnessReferenceMayBeNeverTracked,
  freshnessReferenceMissing,
  markNeverTrackedReferences,
} from "./document-freshness-references.js";
import { archiveScopes } from "./historical-documents.js";
import { observeToolGeneratedDocuments } from "./document-tool-ownership-observation.js";
import { sha256 } from "./integrity.js";
import { lintRepositoryKnowledge } from "./lint-query.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import { relationWebSuccessors } from "./relation-web-supersession.js";
import type { KnowledgeLintResult } from "./types.js";

const MAXIMUM_FINDINGS = 256;
const MAXIMUM_TEXT_BYTES = 1024 * 1024;
const findingCodes: ReadonlyMap<string, DocumentFreshnessFindingSource> = new Map([
  ["entrypoint_reference_missing", "entrypoint_reference_missing"],
  ["markdown_link_target_missing", "markdown_link_target_missing"],
]);
export interface DocumentFreshnessObservation {
  status: "observed" | "unavailable";
  currentRevision: string | null;
  /** ADR-0716: queued suspicions read from the suspicion queue, records excluded. */
  queuedSuspicions: number;
  /** ADR-0716: the resident check and capacity drops behind the queue; null when unobserved. */
  suspicionQueue: DocumentFreshnessQueueHealth | null;
  /** ADR-1066: what the check for removed code names could not say; null when unobserved. */
  codeNames: DocumentCodeNameHealth | null;
  findings: DocumentFreshnessFindingV1[];
  truncated: number;
  /**
   * False when a bound left out a document a source reported: the documents past
   * `MAXIMUM_FINDINGS`, or reference findings the lint report collapsed into one truncation issue,
   * or when the agents' answers could not be read or decided (ADR-1064), or when the check for
   * removed code names failed or has documents left (ADR-1066).
   * A finding missing from an incomplete observation may still stand.
   */
  complete: boolean;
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
/** Whether the reference lint collapsed findings of a source code into one truncation issue. */
function lintCutFindings(lint: KnowledgeLintResult): boolean {
  return lint.issues.some(
    (issue) =>
      issue.code === "document_reference_findings_truncated" &&
      (issue.reasons ?? []).some((code) => findingCodes.has(code)),
  );
}

/** The bytes of a regular file within the text bound, or null for anything else. */
function boundedDocumentBytes(path: string): Buffer | null {
  try {
    const stat = lstatSync(path);
    return stat.isFile() && stat.size <= MAXIMUM_TEXT_BYTES ? readFileSync(path) : null;
  } catch {
    return null;
  }
}

interface ObservedDocument {
  path: string;
  documentHash: string;
  blobNames: string[];
  publicationGroup: DocumentFreshnessPublicationGroup;
  references: DocumentFreshnessReference[];
  removedNames: DocumentFreshnessRemovedName[];
}

/** Reads each document once and keeps only what a finding needs, never the bodies. */
function observedDocuments(input: {
  root: string;
  paths: readonly string[];
  publicationRoot: string;
  scopes: ReturnType<typeof archiveScopes>;
  rolePaths: ReadonlySet<string>;
  removedNames: ReadonlyMap<string, readonly DocumentFreshnessRemovedName[]>;
  assessments: NonNullable<Awaited<ReturnType<typeof readSettledFreshnessAnswers>>>;
}): ObservedDocument[] {
  const oracle = filesystemDocumentFreshnessOracle(input.root);
  return input.paths.flatMap((path) => {
    const bytes = boundedDocumentBytes(resolve(input.root, path));
    if (bytes === null) return [];
    const content = bytes.toString("utf8");
    const documentHash = sha256(bytes);
    return {
      path,
      documentHash,
      blobNames: gitBlobNames(bytes),
      publicationGroup: documentFreshnessPublicationGroup({
        path,
        content,
        publicationRoot: input.publicationRoot,
        archiveScopes: input.scopes,
        rolePaths: input.rolePaths,
      }),
      references: documentFreshnessReferences({ path, content, oracle }),
      removedNames: statedRemovedNames(
        content,
        input.removedNames.get(path) ?? [],
        answeredCodeNames(input.assessments, path, documentHash),
      ),
    };
  });
}

/** Whether no question is missing because an answer store or the code name check went unread. */
function everyQuestionRead(
  queue: Awaited<ReturnType<typeof queuedLivingSuspicions>>["health"],
  names: DocumentCodeNameHealth,
): boolean {
  return (
    queue.answers !== "agent_store_unreadable" &&
    queue.answers !== "own_answers_unreadable" &&
    queue.answers !== "undecided" &&
    names.status === "read" &&
    names.waitingDocuments === 0
  );
}

/** ADR-1117: without its own answers the stage asks again what it answered, so the queue says so. */
async function settledAnswers(root: string, health: DocumentFreshnessQueueHealth) {
  const assessments = await readSettledFreshnessAnswers(root);
  return assessments === null
    ? {
        assessments: [],
        suspicionQueue: { ...health, answers: "own_answers_unreadable" as const },
      }
    : { assessments, suspicionQueue: health };
}

/**
 * The question a document raises, or null when nothing asks about it any more: its suspicions
 * are settled, no source is left, or a kept answer names this same finding (ADR-1117).
 */
async function openFinding(input: {
  root: string;
  head: string;
  document: ObservedDocument;
  sources: ReadonlySet<DocumentFreshnessFindingSource>;
  suspicions: Parameters<typeof openSuspicions>[0]["suspicions"];
  revisions: RaisedRevisions;
  assessments: Parameters<typeof answeredQuestions>[0];
  neverTracked: ReadonlySet<string>;
  supersededBy: string | null;
  detectedAt: string;
  givenUp: GivenUpFreshnessQuestion;
}): Promise<DocumentFreshnessFindingV1 | null> {
  const { root, head, document, suspicions, revisions } = input;
  const { path, documentHash } = document;
  const answered = answeredQuestions(input.assessments, path, documentHash);
  const open = openSuspicions({ suspicions, revisions, document, answered });
  const sources = [...input.sources].filter(
    (source) =>
      (source !== "document_suspect" || open.length > 0) &&
      (source !== "code_name_missing" || document.removedNames.length > 0),
  );
  if (sources.length === 0) return null;
  const references = markNeverTrackedReferences(document.references, input.neverTracked);
  const missingTargets = [
    ...new Set(references.filter(freshnessReferenceMissing).map((item) => item.target)),
  ].sort();
  const finding = await askableFinding({
    open,
    givenUp: input.givenUp,
    findingOf: async (asked) => {
      const queued = await joinedSuspicion({ root, head, revisions, open: asked });
      return documentFreshnessFinding({
        documentPath: path,
        documentHash,
        currentRevision: head,
        suspicion: suspicionInput(queued),
        sources,
        connectedPathChanges: await connectedPathChanges({ root, head, queued, missingTargets }),
        namedObjects: await suspicionNamedObjects({ root, head, queued }),
        references,
        removedNames: document.removedNames,
        publicationGroup: document.publicationGroup,
        supersededBy: input.supersededBy,
        detectedAt: input.detectedAt,
      });
    },
  });
  const asks = finding.reasons.length > 0 && finding.publicationGroup !== "historical";
  return asks && !documentFreshnessFindingAnswered(finding, answered) ? finding : null;
}

export async function observeDocumentFreshnessFindings(input: {
  repositoryRoot: string;
  now: Date;
  lint?: KnowledgeLintResult;
  /** The base commit Lervo assembled, when the root is a knowledge store view. */
  assembledCommit?: string | null;
  /** The checkout whose store the agents' gates write, when the root is a view of it. */
  agentCheckout?: string | null;
  /** The questions the caller could gather no whole evidence for; absent, none (ADR-1125). */
  givenUp?: GivenUpFreshnessQuestion;
}): Promise<DocumentFreshnessObservation> {
  const root = resolve(input.repositoryRoot);
  let head: string;
  try {
    head = (await residentGit(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  } catch {
    return {
      status: "unavailable",
      currentRevision: null,
      queuedSuspicions: 0,
      suspicionQueue: null,
      codeNames: null,
      findings: [],
      truncated: 0,
      complete: false,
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
  const reading = await queuedLivingSuspicions({
    root,
    head,
    now: input.now,
    recordRoots,
    assembledCommit: input.assembledCommit ?? null,
    agentCheckout: input.agentCheckout ?? null,
  });
  const queued = reading.queued;
  for (const path of queued.keys()) add(path, "document_suspect");
  for (const issue of lint.issues) {
    const source = findingCodes.get(issue.code);
    if (source !== undefined) add(issue.path, source);
  }
  const codeNames = await observeRemovedCodeNames({
    ...{ root, policy, recordRoots },
    commit: head,
    assembledCommit: input.assembledCommit ?? null,
  });
  for (const path of codeNames.removed.keys()) add(path, "code_name_missing");
  const taxonomy: DecisionTaxonomy | null = await loadDecisionTaxonomy(root).catch(() => null);
  const scopes = archiveScopes(taxonomy);
  const rolePaths = new Set((taxonomy?.documentPolicy.roles ?? []).map((role) => role.path));
  const successors = await supersededDocuments(root);
  // ADR-0473: a repository tool owns these bytes, so no refresh is ever proposed for them.
  const toolGenerated = await observeToolGeneratedDocuments({
    repositoryRoot: root,
    paths: [...sources.keys()],
    roles: taxonomy?.documentPolicy.roles ?? [],
  });
  const paths = [...sources.keys()].filter((path) => !toolGenerated.has(path)).sort();
  const { assessments, suspicionQueue } =
    queued.size === 0 && codeNames.removed.size === 0
      ? { assessments: [], suspicionQueue: reading.health }
      : await settledAnswers(root, reading.health);
  const documents = observedDocuments({
    ...{ root, scopes, rolePaths },
    paths: paths.slice(0, MAXIMUM_FINDINGS),
    publicationRoot: policy.publicationRoot,
    removedNames: codeNames.removed,
    assessments,
  });
  // ADR-0558: one history lookup for every absent target in this observation that may need it.
  const neverTracked = await neverTrackedReferenceTargets({
    root,
    head,
    targets: documents.flatMap((document) =>
      document.references
        .filter(freshnessReferenceMayBeNeverTracked)
        .flatMap(freshnessReferenceHistoryTargets),
    ),
  });
  const revisions = await raisedRevisions(root, [...queued.values()].flat());
  const findings: DocumentFreshnessFindingV1[] = [];
  for (const document of documents) {
    const finding = await openFinding({
      ...{ root, head, document, assessments, neverTracked, revisions },
      sources: sources.get(document.path)!,
      suspicions: queued.get(document.path) ?? [],
      supersededBy: successors.get(document.path) ?? null,
      detectedAt: input.now.toISOString(),
      givenUp: input.givenUp ?? (() => null),
    });
    if (finding !== null) findings.push(finding);
  }
  return {
    status: "observed",
    currentRevision: head,
    queuedSuspicions: queued.size,
    suspicionQueue,
    codeNames: codeNames.health,
    findings,
    truncated: Math.max(0, paths.length - MAXIMUM_FINDINGS),
    complete:
      !lintCutFindings(lint) &&
      paths.length <= MAXIMUM_FINDINGS &&
      everyQuestionRead(suspicionQueue, codeNames.health),
  };
}
