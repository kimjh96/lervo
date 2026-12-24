import { observeKnowledgeQueryArtifact } from "./knowledge-query-verification.js";
import { projectTaskQuery } from "@lervo/context";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  queryRepositoryKnowledge,
  repositoryKnowledgeBuilt,
  type KnowledgeQueryResult,
} from "@lervo/repository-knowledge";
import {
  selectEvidenceCandidates,
  type EvidenceOmission,
  type InteractiveKnowledgeEvidence,
  collectInteractiveKnowledgeSources,
  withRetrievalPreparationBudget,
  type RepositoryQualityInput,
  APPLIED_OWNER_RULES_MAXIMUM_BYTES,
  prepareAppliedInstructionContext,
  productDefaultRepositoryKnowledgeRanker,
} from "@lervo/repository-context";
import { knowledgeUsage } from "./knowledge-usage.js";
import { writeCommandError } from "./command-error-output.js";
import { knowledgeQueryFailure } from "./knowledge-query-failure.js";
import type { CliIo } from "./types.js";
import { queryOpenTerminalTurn, type OpenTerminalTurn } from "./terminal-open-turns.js";
import {
  failedQueryOutcome,
  recordKnowledgeQueryAnswered,
  retrievalOutcome,
  type KnowledgeQueryRunOutcome,
} from "./knowledge-query-answered.js";
import {
  knowledgeQueryCoverageNotes,
  knowledgeQueryResultLines,
  knowledgeQueryUnpreparedLine,
} from "./knowledge-query-output.js";
import { knowledgeQueryRetrieval } from "./knowledge-query-retrieval.js";
import { recordKnowledgeQueryTurnSelection } from "./knowledge-query-turn-selection.js";
import { governingPreference, repositoryPathsNamedIn } from "./governing-preference.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import { ruleFolderRetired, storeOwnerRules } from "./store-owner-rules.js";

/** Exit code of a query that ran but could not prepare its recommendations. */
const RECOMMENDATIONS_NOT_PREPARED_EXIT = 3;

type QueryValues = {
  path?: string[];
  artifact?: string[];
  action?: string[];
  continuation?: string;
};

/** The applied owner rules when context quality prepared none: the store's, or the rule folder's. */
function queryAppliedInstructions(
  repositoryRoot: string,
  executionRoot: string,
  values: QueryValues,
) {
  return prepareAppliedInstructionContext({
    repositoryRoot,
    storeRules: storeOwnerRules(repositoryRoot, executionRoot),
    expectedPaths: values.path ?? null,
    // ADR-0719: every applicable rule in full, never cut by a byte budget or in path order.
    maximumBytes: APPLIED_OWNER_RULES_MAXIMUM_BYTES,
    targets: { artifactKinds: values.artifact ?? [], requestedActions: values.action ?? [] },
  });
}

/** Where to read the full rules: the store's reader once the rule folder is gone. */
async function appliedRulesHint(repositoryRoot: string): Promise<string> {
  const where = (await ruleFolderRetired(repositoryRoot))
    ? "with `lervo knowledge rules show <rule-id>`"
    : "in docs/instructions/generated/";
  return `Inspect applicable full rules ${where}; use --path for known targets. Keep conditions and exceptions intact.`;
}

/** The context-quality preparation bound to the recommendations the query found. */
function queryQualityInput(input: {
  repositoryRoot: string;
  executionRoot: string;
  query: string;
  projectedQuery: string;
  values: QueryValues;
  result: KnowledgeQueryResult;
}): RepositoryQualityInput {
  return {
    repositoryRoot: input.repositoryRoot,
    storeRules: storeOwnerRules(input.repositoryRoot, input.executionRoot),
    origin: "terminal",
    recordObservation: true,
    task: {
      intent: input.query,
      continuation: input.values.continuation ?? "",
      targetPaths: input.values.path ?? [],
      artifactKinds: input.values.artifact ?? [],
      requestedActions: input.values.action ?? [],
      conversationLocale: null,
      publicationLocale: null,
      retrievalLanguages: ["en"],
    },
    instructionMaximumBytes: APPLIED_OWNER_RULES_MAXIMUM_BYTES,
    evidenceMaximumBytes: 12 * 1024,
    retrieval: "completed",
    candidates: selectEvidenceCandidates(input.result.hits).candidates,
    sourceSnapshotId: input.result.sourceSnapshotId,
    retrievalBuildId: input.result.ranking?.adapterBuildId ?? "",
    projectedQueries: [input.projectedQuery],
  };
}

/** Every recommended document the answer gives no exact text for, and why. */
function omittedEvidence(
  result: KnowledgeQueryResult,
  quality: { omittedPassages: EvidenceOmission[] },
): EvidenceOmission[] {
  return [...quality.omittedPassages, ...selectEvidenceCandidates(result.hits).omitted];
}

/** What the text answer starts with: the recommendations, or why there are none. */
function recommendationLines(
  retrieval: Awaited<ReturnType<typeof knowledgeQueryRetrieval>>,
  knowledgeBuild: "built" | "not_built",
  evidence: InteractiveKnowledgeEvidence,
  omittedPassages: readonly EvidenceOmission[],
  omittedWords: readonly string[],
): string[] {
  return retrieval.status === "completed"
    ? knowledgeQueryResultLines(
        retrieval.result,
        knowledgeBuild,
        evidence,
        omittedPassages,
        omittedWords,
      )
    : [
        knowledgeQueryUnpreparedLine(retrieval),
        ...knowledgeQueryCoverageNotes(knowledgeBuild, evidence),
      ];
}

/** The query's arguments; a refusal here is a usage error, answered with the command's usage. */
function parseQueryArguments(args: string[]) {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean" },
      record: { type: "boolean" },
      "verify-artifact": { type: "string" },
      "expected-plan": { type: "string" },
      baseline: { type: "string" },
      "verification-definition": { type: "string" },
      path: { type: "string", multiple: true },
      artifact: { type: "string", multiple: true },
      action: { type: "string", multiple: true },
      continuation: { type: "string" },
    },
  });
  const query = parsed.positionals.join(" ").trim();
  if (query === "") throw new Error("A query sentence is required.");
  if ((parsed.values.path?.length ?? 0) > 64)
    throw new Error("At most 64 target paths are supported.");
  if ((parsed.values.artifact?.length ?? 0) > 32 || (parsed.values.action?.length ?? 0) > 32)
    throw new Error("At most 32 artifact kinds and requested actions are supported.");
  if (
    Boolean(parsed.values["verify-artifact"]) !== Boolean(parsed.values["expected-plan"]) ||
    ((parsed.values.baseline || parsed.values["verification-definition"]) &&
      !parsed.values["verify-artifact"])
  )
    throw new Error(
      "Artifact verification requires --verify-artifact and --expected-plan together.",
    );
  return { parsed, query };
}

export async function runKnowledgeQuery(args: string[], io: CliIo): Promise<number> {
  let parsed: ReturnType<typeof parseQueryArguments>["parsed"];
  let query: string;
  try {
    ({ parsed, query } = parseQueryArguments(args));
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n${knowledgeUsage}\n`);
    return 1;
  }
  const started = performance.now();
  const occurredAt = new Date().toISOString();
  let run: { root: string; turn: OpenTerminalTurn | null } | null = null;
  // One run has one outcome: a failure after the answer was recorded, such as its output, is not
  // recorded as a second run.
  let runRecorded = false;
  const recordRun = async (outcome: KnowledgeQueryRunOutcome): Promise<void> => {
    if (run === null || runRecorded) return;
    runRecorded = true;
    const recorded = await recordKnowledgeQueryAnswered({
      ...run,
      purpose: query,
      outcome,
      durationMs: performance.now() - started,
      occurredAt,
    });
    if (recorded.status === "failed")
      io.stderr(`Lervo could not record this query run (${recorded.code}).\n`);
  };
  try {
    // In a linked worktree the query ranks against the registered repository's projection and
    // binds to the session's turn there; selections still name the worktree's own bytes.
    const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
    const repositoryRoot = roots.evidenceRoot;
    const turn = await queryOpenTerminalTurn(repositoryRoot);
    run = { root: repositoryRoot, turn };
    // ADR-0649: evidence that cannot be verified is left out and named, never the query's rules.
    const { sources: supplementalSources, evidence } =
      await collectInteractiveKnowledgeSources(repositoryRoot);
    const projection = projectTaskQuery({
      intent: query,
      continuation: parsed.values.continuation ?? "",
      targetPaths: parsed.values.path ?? [],
    });
    // ADR-0556: canonical documents naming the target paths, given or written in the sentence.
    const canon = await governingPreference(repositoryRoot, [
      ...new Set([...(parsed.values.path ?? []), ...repositoryPathsNamedIn(repositoryRoot, query)]),
    ]);
    const retrieval = await knowledgeQueryRetrieval(() =>
      withRetrievalPreparationBudget((signal) =>
        queryRepositoryKnowledge({
          repositoryRoot,
          query: projection.query,
          supplementalSources,
          ranker: productDefaultRepositoryKnowledgeRanker,
          canon,
          request: [query, ...(parsed.values.path ?? [])].join("\n"),
          signal,
        }),
      ),
    );
    const result = retrieval.status === "completed" ? retrieval.result : null;
    const verificationRequest = parsed.values["verify-artifact"]
      ? {
          artifactPath: parsed.values["verify-artifact"],
          planDigest: parsed.values["expected-plan"]!,
          ...(parsed.values.baseline ? { baselinePath: parsed.values.baseline } : {}),
          ...(parsed.values["verification-definition"]
            ? { definitionPath: parsed.values["verification-definition"] }
            : {}),
        }
      : null;
    // Without recommendations, context quality has nothing to bind and an artifact nothing to be
    // verified against: both are named as not prepared, never as empty or passed.
    const observed =
      result === null
        ? null
        : await observeKnowledgeQueryArtifact(
            queryQualityInput({
              repositoryRoot,
              executionRoot: roots.executionRoot,
              query,
              projectedQuery: projection.query,
              values: parsed.values,
              result,
            }),
            verificationRequest,
            roots.executionRoot,
          );
    const quality = observed?.preparation ?? null;
    const omittedPassages = result && quality && omittedEvidence(result, quality);
    const verification = observed?.value.verification ?? null;
    const instructions =
      quality?.instructions ??
      (await queryAppliedInstructions(repositoryRoot, roots.executionRoot, parsed.values));
    const knowledgeBuild = (await repositoryKnowledgeBuilt(repositoryRoot)) ? "built" : "not_built";
    await recordKnowledgeQueryTurnSelection({
      root: repositoryRoot,
      executionRoot: roots.executionRoot,
      turn,
      hits: result?.hits ?? [],
    });
    await recordRun(retrievalOutcome(retrieval));
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify({ ...result, retrieval: result === null ? retrieval : { status: "completed" }, knowledgeBuild, evidence, query, projection, instructions, quality: quality?.result ?? null, passages: quality?.passages ?? null, omittedPassages, recording: quality?.recording ?? null, verification, verificationRecording: observed?.value.verificationRecording ?? null }, null, 2)}\n`
        : [
            ...recommendationLines(
              retrieval,
              knowledgeBuild,
              evidence,
              omittedPassages ?? [],
              projection.omittedWords,
            ),
            `Applied owner instructions: ${instructions.report.status}; ${instructions.report.preparedCount} complete clauses prepared; ${instructions.report.omittedCount ?? "unknown"} omitted; provider delivery unobserved.`,
            ...(instructions.report.status === "complete"
              ? []
              : [await appliedRulesHint(repositoryRoot)]),
            ...(instructions.context ? [instructions.context] : []),
            ...(quality === null
              ? []
              : [
                  `Context quality: ${quality.result.status}; ${quality.result.reasonCodes.join(", ")}.`,
                ]),
            ...(verification
              ? [
                  `Artifact verification: ${verification.disposition}; ${verification.reasonCodes.join(", ")}.`,
                ]
              : verificationRequest !== null && result === null
                ? [
                    "Artifact verification: not run; the recommendations it is verified against were not prepared.",
                  ]
                : []),
            ...(quality?.passages ?? []).map(
              (passage) =>
                `Exact evidence (${passage.path}; ${passage.contentHash}):\n${passage.content}`,
            ),
            "",
          ].join("\n"),
    );
    if (result === null) return RECOMMENDATIONS_NOT_PREPARED_EXIT;
    return verification && verification.disposition !== "passed" ? 2 : 0;
  } catch (error) {
    // Arguments were accepted, so the usage would not help: the failure is named as itself.
    const failure = knowledgeQueryFailure(error);
    await recordRun(failedQueryOutcome(failure));
    writeCommandError(io, failure, { json: parsed.values.json === true });
    return 1;
  }
}
