import {
  agentMemoryCanonInstruction,
  agentMemoryCanonOneRuleInstruction,
  agentMemoryCanonOneRuleRequest,
  agentMemoryCanonRequest,
  parseAgentMemoryCanonOneRuleResponse,
  parseAgentMemoryCanonResponse,
  sha256,
  type AgentMemoryCanonVerdict,
} from "@lervo/repository-knowledge";

import type { AgentMemoryCanonDue } from "./agent-memory-canon-due.js";
import type { AgentMemoryCanonQuestion } from "./agent-memory-canon-question.js";
import { agentMemoryCanonRuleKey } from "./agent-memory-canon-state.js";
import { BESIDE_CYCLES_PURPOSE } from "./foreground-share.js";
import {
  runGovernedCaptureCall,
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";

export type AgainstCanonJudged =
  /** One verdict for each entry asked about, null where the answer gave none for it. */
  | { status: "judged"; verdicts: (AgentMemoryCanonVerdict | null)[] }
  /** The call gave nothing to read about any entry. */
  | { status: "unanswered" }
  | { status: "deferred"; reason: GovernedCallDeferral }
  | { status: "stopped" };

const askedText = ({ stored: { entry } }: AgentMemoryCanonDue) => ({
  kind: entry.kind,
  subject: entry.subject,
  text: entry.text,
});

/** A question as its call sends and reads it. */
function wording(question: AgentMemoryCanonQuestion) {
  if (question.kind === "one_entry") {
    const { entry, rules } = question;
    const known = new Set(rules.map((rule) => rule.ruleId));
    return {
      asks: [entry.key, rules.map(agentMemoryCanonRuleKey)],
      systemPrompt: agentMemoryCanonInstruction,
      request: () => agentMemoryCanonRequest({ entry: askedText(entry), rules }),
      read: (value: unknown) => [parseAgentMemoryCanonResponse(value, known)],
    };
  }
  const { entries, rule } = question;
  return {
    asks: [entries.map((item) => item.key), agentMemoryCanonRuleKey(rule)],
    systemPrompt: agentMemoryCanonOneRuleInstruction,
    request: () => agentMemoryCanonOneRuleRequest({ entries: entries.map(askedText), rule }),
    read: (value: unknown) =>
      parseAgentMemoryCanonOneRuleResponse(value, entries.length, rule.ruleId),
  };
}

/**
 * Asks one question. A call the resident's stop cut short says nothing about its entries, so it is
 * told apart from one that failed.
 */
async function judge(
  context: InstructionCaptureContext,
  ruleSetDigest: string,
  question: AgentMemoryCanonQuestion,
  onAsk: () => void,
): Promise<AgainstCanonJudged> {
  const { asks, systemPrompt, request, read } = wording(question);
  const call = await runGovernedCaptureCall({
    context,
    call: {
      // The same question keeps its identity, so a deferred call is asked again as itself.
      captureId: `kcap_${sha256(JSON.stringify(asks)).slice(7, 31)}`,
      runPrefix: "memcanon",
      turnEventPrefix: "kmem",
      stage: AGENT_MEMORY_CANON_STAGE,
      purpose: BESIDE_CYCLES_PURPOSE,
    },
    systemPrompt,
    catalogEntries: [],
    sourceRevision: ruleSetDigest,
    request: async () => {
      onAsk();
      return request();
    },
  });
  if (call.status === "deferred") return { status: "deferred", reason: call.reason };
  if (call.status !== "assessed")
    return { status: context.signal.aborted ? "stopped" : "unanswered" };
  try {
    return { status: "judged", verdicts: read(call.value) };
  } catch {
    return { status: "unanswered" };
  }
}

/**
 * Asks one question, and says how long its answer took. What comes before the question, such as
 * finding the provider's CLI, is no part of the answer (ADR-0991).
 */
export async function askAgainstCanon(
  context: InstructionCaptureContext,
  ruleSetDigest: string,
  question: AgentMemoryCanonQuestion,
): Promise<{ judged: AgainstCanonJudged; answeredIn: number }> {
  let askedAt: number | null = null;
  const judged = await judge(context, ruleSetDigest, question, () => {
    askedAt = context.now().getTime();
  });
  return { judged, answeredIn: askedAt === null ? 0 : context.now().getTime() - askedAt };
}
