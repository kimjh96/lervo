import { resolve } from "node:path";

import { loadDecisionTaxonomy, type DecisionTaxonomy } from "@lervo/project";

import { observeRemovedCodeNames, type DocumentCodeNameHealth } from "./document-code-names.js";
import type { GivenUpFreshnessQuestion } from "./document-freshness-askable-question.js";
import { documentFreshnessDocumentOwnership } from "./document-freshness-classification.js";
import type {
  DocumentFreshnessFindingSource,
  DocumentFreshnessFindingV1,
  DocumentFreshnessOwnership,
} from "./document-freshness-contract.js";
import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { documentFreshnessPolicy } from "./document-freshness-policy.js";
import {
  queuedLivingSuspicions,
  type DocumentFreshnessQueueHealth,
} from "./document-freshness-queued-findings.js";
import { raisedRevisions } from "./document-freshness-joined-suspicion.js";
import { openFinding } from "./document-freshness-open-finding.js";
import { readSettledFreshnessAnswers } from "./document-freshness-assessment-store.js";
import { residentGit } from "./document-freshness-resident-git.js";
import {
  referenceTargetHistory,
  type DocumentPathHistoryHealth,
} from "./document-freshness-reference-history.js";
import { recordDocumentLifecycle } from "./document-lifecycle-observation.js";
import {
  freshnessReferenceHistoryTargets,
  freshnessReferenceMayBeNeverTracked,
} from "./document-freshness-references.js";
import { archiveScopes } from "./historical-documents.js";
import {
  observedDocuments,
  type ObservedDocument,
} from "./document-freshness-observed-documents.js";
import { observeToolGeneratedDocuments } from "./document-tool-ownership-observation.js";
import { withAuthorHistoryReuse } from "./document-author-history.js";
import { lintRepositoryKnowledge } from "./lint-query.js";
import { loadRepositoryKnowledgePolicy } from "./policy.js";
import { withProcessCostScope } from "./process-cost-observation.js";
import { withKeptQuestionGit, type QuestionGitHistory } from "./question-git-history.js";
import { readCurrentRelationWeb } from "./relation-web-refresh.js";
import { relationWebSuccessors } from "./relation-web-supersession.js";
import { repositoryScanSignal } from "./scan-abandonment.js";
import type { KnowledgeLintResult } from "./types.js";

const MAXIMUM_FINDINGS = 256;
/** How long the questions of an observation go on at least, unless earlier ones gave way too. */
const QUESTION_MILLISECONDS = 60_000;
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
  /** ADR-1152: what history could not say of the absent paths named; null when unobserved. */
  pathHistory: DocumentPathHistoryHealth | null;
  findings: DocumentFreshnessFindingV1[];
  truncated: number;
  /**
   * False when a bound left out a document a source reported: the documents past
   * `MAXIMUM_FINDINGS`, or reference findings the lint report collapsed into one truncation issue,
   * or when the agents' answers could not be read or decided (ADR-1064), or when the check for
   * removed code names failed or has documents left (ADR-1066), or when a document waits for
   * history to say whether a path it names was ever there (ADR-1152).
   * A finding missing from an incomplete observation may still stand.
   */
  complete: boolean;
  /**
   * ADR-1134: the question of one observed document once more, over the same reading, now that
   * `givenUp` knows of more questions. Null when nothing asks about it. Absent when unobserved.
   */
  narrower?: (
    documentPath: string,
    givenUp: GivenUpFreshnessQuestion,
  ) => Promise<DocumentFreshnessFindingV1 | null>;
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
 * ADR-1206: ends the observation between two documents once its turn is over, with the reason the
 * turn ended for. What Git answered is kept, so the next observation goes on behind it. It does not
 * end where that could not be stored, nor before the questions had their time. Each observation
 * that gives way after another has twice the time of that one, so one comes to the end however
 * many questions open again between two turns.
 */
function questionPause(
  git: QuestionGitHistory,
  clock: (() => Date) | undefined,
  milliseconds: number,
): () => Promise<void> {
  if (clock === undefined) return () => Promise.resolve();
  const signal = repositoryScanSignal(undefined);
  const until = clock().getTime() + milliseconds * 2 ** git.gaveWayInRow;
  let refused = false;
  return async () => {
    if (refused || signal?.aborted !== true || clock().getTime() < until) return;
    if (await git.keptToGiveWay()) signal.throwIfAborted();
    refused = true;
  };
}

interface FreshnessObservationInput {
  repositoryRoot: string;
  now: Date;
  lint?: KnowledgeLintResult;
  /** The base commit Lervo assembled, when the root is a knowledge store view. */
  assembledCommit?: string | null;
  /** The checkout whose store the agents' gates write, when the root is a view of it. */
  agentCheckout?: string | null;
  /** The questions the caller could gather no whole evidence for; absent, none (ADR-1125). */
  givenUp?: GivenUpFreshnessQuestion;
  /** Tells how long the questions went on; absent, they go on to their end. */
  clock?: () => Date;
  /** How long the questions have at least, when the observation before did not give way. */
  questionMilliseconds?: number;
}

export async function observeDocumentFreshnessFindings(
  input: FreshnessObservationInput,
): Promise<DocumentFreshnessObservation> {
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
      pathHistory: null,
      findings: [],
      truncated: 0,
      complete: false,
    };
  }
  let lint = input.lint;
  if (lint === undefined) {
    // ADR-1173: an observation cut by its turn's bound leaves what it read to the next one.
    lint = await withProcessCostScope("lint", () =>
      lintRepositoryKnowledge(root, {
        documentStaleness: "evaluate_and_record",
        preparationCache: "reuse",
      }),
    );
    // ADR-0562 shadow: the lifecycle records beside the reading; it never changes the findings.
    // Nothing of this observation waits for it, so a turn that is over leaves it to a later call.
    if (repositoryScanSignal(undefined)?.aborted !== true)
      await withProcessCostScope("lifecycle", () =>
        recordDocumentLifecycle({ root, now: input.now }),
      ).catch(() => undefined);
  }
  const raised = { ...input, root, head, lint };
  return withKeptQuestionGit(root, head, (git) => raisedFindings({ ...raised, git }));
}

/** What the lint, the queued suspicions, and the code names raise about living documents. */
async function raisedFindings(
  input: Omit<FreshnessObservationInput, "lint"> & {
    root: string;
    head: string;
    lint: KnowledgeLintResult;
    git: QuestionGitHistory;
  },
): Promise<DocumentFreshnessObservation> {
  const { root, head, lint, git } = input;
  const policy = await loadRepositoryKnowledgePolicy(root);
  const { recordRoots } = documentFreshnessPolicy(policy);
  const sources = new Map<string, Set<DocumentFreshnessFindingSource>>();
  // ADR-0716: a record is never suspect, notified, or sent to a provider.
  const add = (path: string, source: DocumentFreshnessFindingSource) => {
    if (!documentFreshnessRecord(path, recordRoots))
      sources.set(path, (sources.get(path) ?? new Set()).add(source));
  };
  const reading = await withProcessCostScope("suspicions", () =>
    queuedLivingSuspicions({
      root,
      head,
      now: input.now,
      recordRoots,
      assembledCommit: input.assembledCommit ?? null,
      agentCheckout: input.agentCheckout ?? null,
    }),
  );
  const queued = reading.queued;
  for (const path of queued.keys()) add(path, "document_suspect");
  for (const issue of lint.issues) {
    const source = findingCodes.get(issue.code);
    if (source !== undefined) add(issue.path, source);
  }
  const codeNames = await withProcessCostScope("code_names", () =>
    observeRemovedCodeNames({
      ...{ root, policy, recordRoots },
      commit: head,
      assembledCommit: input.assembledCommit ?? null,
    }),
  );
  for (const path of codeNames.removed.keys()) add(path, "code_name_missing");
  const taxonomy: DecisionTaxonomy | null = await loadDecisionTaxonomy(root).catch(() => null);
  const scopes = archiveScopes(taxonomy);
  const rolePaths = new Set((taxonomy?.documentPolicy.roles ?? []).map((role) => role.path));
  const successors = await withProcessCostScope("supersession", () => supersededDocuments(root));
  // ADR-0473: a repository tool owns these bytes, so no refresh is ever proposed for them.
  const toolGenerated = await withAuthorHistoryReuse(
    () =>
      observeToolGeneratedDocuments({
        repositoryRoot: root,
        paths: [...sources.keys()],
        roles: taxonomy?.documentPolicy.roles ?? [],
      }),
    git.authors,
  );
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
  const history = await withProcessCostScope("path_history", () =>
    referenceTargetHistory({
      root,
      head,
      assembledCommit: input.assembledCommit ?? null,
      targets: documents.flatMap((document) =>
        document.references
          .filter(freshnessReferenceMayBeNeverTracked)
          .flatMap(freshnessReferenceHistoryTargets),
      ),
    }),
  );
  const revisions = await raisedRevisions(root, [...queued.values()].flat());
  const findings: DocumentFreshnessFindingV1[] = [];
  let waitingDocuments = 0;
  const questionOf = (document: ObservedDocument, givenUp: GivenUpFreshnessQuestion) =>
    openFinding({
      ...{ root, head, document, assessments, history, revisions, ask: git.ask },
      sources: sources.get(document.path)!,
      suspicions: queued.get(document.path) ?? [],
      supersededBy: successors.get(document.path) ?? null,
      detectedAt: input.now.toISOString(),
      givenUp,
    });
  const pause = questionPause(
    git,
    input.clock,
    input.questionMilliseconds ?? QUESTION_MILLISECONDS,
  );
  await withProcessCostScope("questions", async () => {
    for (const document of documents) {
      await pause();
      const finding = await questionOf(document, input.givenUp ?? (() => null));
      if (finding === "waits_for_history") waitingDocuments += 1;
      else if (finding !== null) findings.push(finding);
    }
  });
  return {
    status: "observed",
    currentRevision: head,
    queuedSuspicions: queued.size,
    suspicionQueue,
    codeNames: codeNames.health,
    pathHistory: { ...history.health, waitingDocuments },
    findings,
    truncated: Math.max(0, paths.length - MAXIMUM_FINDINGS),
    complete:
      !lintCutFindings(lint) &&
      paths.length <= MAXIMUM_FINDINGS &&
      waitingDocuments === 0 &&
      everyQuestionRead(suspicionQueue, codeNames.health),
    narrower: async (documentPath, givenUp) => {
      const document = documents.find(({ path }) => path === documentPath);
      const finding = document === undefined ? null : await questionOf(document, givenUp);
      return finding === "waits_for_history" ? null : finding;
    },
  };
}
