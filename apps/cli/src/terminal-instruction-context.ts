import {
  prepareAppliedInstructionContext,
  prepareRepositoryQualityContext,
  repositoryQualityBuild,
} from "@lervo/repository-context";
import { capContextBytes } from "./terminal-context-budget.js";
import { storeOwnerRules } from "./store-owner-rules.js";

/**
 * ADR-0635: the intent for a prompt with no text, such as an image-only message. The quality
 * request requires a non-empty intent; without one, every such prompt recorded a contract failure.
 */
const PROMPT_WITHOUT_TEXT_INTENT = "(prompt without text)";

/**
 * The prompt's preamble and the optional lines that fit after it. Owner rules are not packed here:
 * knowledge delivery brings each rule once per session, before the read or action it covers
 * (ADR-0687). The quality observation still runs with no instruction budget, so its report says
 * the prompt itself prepared no rule, and `knowledge.delivery.recorded` says what was delivered.
 */
export async function prepareTerminalInstructionPreamble(input: {
  root: string;
  preamble: string;
  maximumBytes: number;
  prompt: string;
  /** Optional complete lines, such as ADR-0538 find pointers, added only while they fit. */
  optionalLines?: readonly string[];
  sourceSnapshotId: string;
  /** Whether the quality observation is recorded; defaults to true. */
  record?: boolean;
}) {
  const context = capContextBytes(input.preamble, input.maximumBytes);
  // Under store authority the report counts the store's rules, as delivery gives them.
  const storeRules = storeOwnerRules(input.root);
  const quality = await prepareRepositoryQualityContext({
    recordObservation: input.record ?? true,
    repositoryRoot: input.root,
    storeRules,
    origin: "terminal",
    task: {
      intent: input.prompt.trim() === "" ? PROMPT_WITHOUT_TEXT_INTENT : input.prompt,
      continuation: "",
      targetPaths: [],
      artifactKinds: [],
      requestedActions: [],
      conversationLocale: null,
      publicationLocale: null,
      retrievalLanguages: [],
    },
    instructionMaximumBytes: 0,
    evidenceMaximumBytes: 0,
    retrieval: "not_run",
    candidates: [],
    sourceSnapshotId: input.sourceSnapshotId,
    retrievalBuildId: repositoryQualityBuild,
  });
  const report =
    quality.instructions?.report ??
    (
      await prepareAppliedInstructionContext({
        repositoryRoot: input.root,
        storeRules,
        expectedPaths: null,
        maximumBytes: 0,
      })
    ).report;
  // Optional lines are added whole, in order, while they fit.
  const lines = input.optionalLines ?? [];
  let optionalLineCount = 0;
  while (
    optionalLineCount < lines.length &&
    Buffer.byteLength(`${context}\n\n${lines.slice(0, optionalLineCount + 1).join("\n")}`) <=
      input.maximumBytes
  )
    optionalLineCount += 1;
  return {
    preamble:
      optionalLineCount === 0
        ? context
        : `${context}\n\n${lines.slice(0, optionalLineCount).join("\n")}`,
    optionalLineCount,
    report,
    quality: quality.result,
  };
}
