import { sha256, type AgentMemoryCanonVerdict } from "@lervo/repository-knowledge";

import {
  agentMemoryCanonWording,
  type AgentMemoryCanonQuestion,
} from "./agent-memory-canon-question.js";
import { AGENT_MEMORY_TURN_EVENT_PREFIX } from "./agent-memory-store.js";
import { AGENT_MEMORY_CANON_PURPOSE } from "./foreground-share.js";
import {
  runGovernedCaptureCall,
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

const AGENT_MEMORY_CANON_STAGE = "agent_memory_canon_check";
/** What the identities of the check's runs start with. */
const AGENT_MEMORY_CANON_RUN_PREFIX = "memcanon";

export type AgainstCanonJudged =
  /** One verdict for each entry asked about, null where the answer gave none for it. */
  | { status: "judged"; verdicts: (AgentMemoryCanonVerdict | null)[] }
  /** The call gave no verdict on any entry. */
  | { status: "unanswered" }
  | { status: "deferred"; reason: GovernedCallDeferral }
  | { status: "stopped" };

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
  const { asks, systemPrompt, sharedContext, request, read } = agentMemoryCanonWording(question);
  const call = await runGovernedCaptureCall({
    context,
    call: {
      // The same question keeps its identity, so a deferred call is asked again as itself.
      captureId: `kcap_${sha256(JSON.stringify(asks)).slice(7, 31)}`,
      runPrefix: AGENT_MEMORY_CANON_RUN_PREFIX,
      turnEventPrefix: AGENT_MEMORY_TURN_EVENT_PREFIX,
      stage: AGENT_MEMORY_CANON_STAGE,
      purpose: AGENT_MEMORY_CANON_PURPOSE,
    },
    systemPrompt,
    ...(sharedContext === undefined ? {} : { sharedContext }),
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
    const verdicts = read(call.value);
    const nothing = verdicts.every((verdict) => verdict === null);
    return nothing ? { status: "unanswered" } : { status: "judged", verdicts };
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
