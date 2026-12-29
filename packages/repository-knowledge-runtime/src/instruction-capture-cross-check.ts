import {
  durableInstructionCrossCheckInstruction,
  durableInstructionCrossCheckRequest,
  parseDurableInstructionCrossCheckResponse,
  replacedRuleTexts,
  wholeReplacedRuleTexts,
  type CitedSectionText,
  type DurableInstructionCrossCheckRequest,
  type GroundedDurableInstruction,
  type LaterRuleConflict,
  type RuleComparison,
} from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureAssessmentCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import { captureEarlierTurns } from "./instruction-capture-earlier-turns.js";
import { exchangeOf } from "./instruction-capture-exchange.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

export const INSTRUCTION_CROSS_CHECK_STAGE = "instruction_cross_check";

export type CapturedInstructionCrossCheck =
  | {
      status: "agree" | "disagree";
      reasonIds: string[];
      /** ADR-0959: what the check compared to reach it. */
      comparison?: RuleComparison;
      /** ADR-1084: the later rules it conflicts with, as the check named them. */
      laterConflicts: LaterRuleConflict[];
      tokens: number;
      /** The later rules whose text the check was given. */
      laterRules: Array<{ path: string }>;
    }
  | Extract<InstructionCaptureAssessmentCall, { status: "deferred" | "failed" }>;

function exchangeOwnerText(capture: QueuedInstructionCapture): { ownerText: string } {
  const exchange = exchangeOf(capture);
  if (exchange === undefined) return { ownerText: capture.ownerTurn };
  return {
    ownerText: [...exchange.earlier.map((message) => message.ownerTurn), capture.ownerTurn].join(
      "\n\n",
    ),
  };
}

/**
 * ADR-0561: before a captured rule is stored, an independent no-capability session that did not
 * write it compares it with the owner turn. Every rule is checked: even when the
 * statement is the owner's own words, its title and exceptions are not. Only a valid `agree` lets the
 * rule be stored.
 */
export async function crossCheckCapturedInstruction(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  instruction: GroundedDurableInstruction;
  /** The older rules storing this one deletes. */
  replacedPaths: readonly string[];
  /** Rules the owner stated after this turn's words; the rule must not contradict them. */
  laterPaths?: readonly string[];
  catalogEntries: ReadonlyArray<{ path: string; contentHash: string; excerpt: string }>;
  /** Each named rule's text, which the catalog may carry by title only (ADR-0702). */
  ruleTexts?: ReadonlyArray<{ path: string; excerpt: string }>;
  /** Reads a replaced rule's whole text as planning did, for an amendment (ADR-0707). */
  readRule?: (path: string) => Promise<string | null>;
  sourceRevision: string;
  /** ADR-0809: the canonical sections the owner's words point to, as they are now. */
  citedSections?: readonly CitedSectionText[];
  /**
   * ADR-0809: the rule this one restates from the same words, since a section it cites changed;
   * it is judged by the sections, not as a rule the owner's words end.
   */
  restates?: { path: string; text: string };
}): Promise<CapturedInstructionCrossCheck> {
  const texts = input.ruleTexts ?? input.catalogEntries;
  const replacedPaths = input.replacedPaths.filter((path) => path !== input.restates?.path);
  const replaces =
    input.readRule === undefined
      ? replacedRuleTexts(replacedPaths, texts)
      : await wholeReplacedRuleTexts(replacedPaths, input.readRule, texts);
  const laterRules = replacedRuleTexts(input.laterPaths ?? [], texts).filter(
    (rule) => rule.text !== null,
  );
  let request: DurableInstructionCrossCheckRequest | null = null;
  const call = await runGovernedCaptureCall({
    context: input.context,
    call: {
      captureId: input.capture.captureId,
      runPrefix: "capturecheck",
      turnEventPrefix: "kchk",
      stage: INSTRUCTION_CROSS_CHECK_STAGE,
      // ADR-0755: the rule settles in the cycle that assessed it, not a share later.
      purpose: "owner_rule_cross_check",
    },
    systemPrompt: durableInstructionCrossCheckInstruction,
    catalogEntries: input.catalogEntries,
    sourceRevision: input.sourceRevision,
    request: async () => {
      request = durableInstructionCrossCheckRequest({
        // ADR-0702: the owner's words of the whole exchange, so its later words win here too.
        ...exchangeOwnerText(input.capture),
        precedingAgentTurn: input.capture.precedingAgentTurn,
        // ADR-0954: the same earlier messages the writer read, so a limit it named is not refused.
        earlierTurns: await captureEarlierTurns(
          input.context.storage.paths.repositoryRoot,
          input.capture,
          input.context.now(),
        ),
        instruction: input.instruction,
        replaces,
        laterRules,
        ...(input.citedSections === undefined ? {} : { citedSections: input.citedSections }),
        ...(input.restates === undefined ? {} : { restates: input.restates }),
      });
      return request;
    },
  });
  if (call.status !== "assessed") return call;
  if (request === null) return { status: "failed" };
  let verdict: ReturnType<typeof parseDurableInstructionCrossCheckResponse>;
  try {
    verdict = parseDurableInstructionCrossCheckResponse(call.value, request);
  } catch {
    return { status: "failed" };
  }
  return {
    // The whole turn was sent, so there is nothing left out that could be unclear.
    status: verdict.verdict === "agree" ? "agree" : "disagree",
    reasonIds: verdict.reasonIds,
    ...(verdict.comparison === undefined ? {} : { comparison: verdict.comparison }),
    laterConflicts: verdict.laterConflicts ?? [],
    tokens: call.usage?.totalTokens ?? 0,
    laterRules: laterRules.map(({ path }) => ({ path })),
  };
}
