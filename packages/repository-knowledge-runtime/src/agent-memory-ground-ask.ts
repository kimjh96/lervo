import {
  agentMemoryGroundInstruction,
  agentMemoryGroundRequest,
  parseAgentMemoryGroundResponse,
  sha256,
  type AgentMemoryGroundMaterial,
  type AgentMemoryGroundVerdict,
} from "@lervo/repository-knowledge";

import { AGENT_MEMORY_TURN_EVENT_PREFIX } from "./agent-memory-store.js";
import { AGENT_MEMORY_GROUND_PURPOSE } from "./foreground-share.js";
import {
  runGovernedCaptureCall,
  type GovernedCallDeferral,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";

const AGENT_MEMORY_GROUND_STAGE = "agent_memory_ground_check";
/** What the identities of the judgment's runs start with. */
const AGENT_MEMORY_GROUND_RUN_PREFIX = "memground";

export type GroundAsked =
  | { status: "judged"; verdict: AgentMemoryGroundVerdict; answeredIn: number }
  /** The call gave no verdict to read. */
  | { status: "unanswered"; answeredIn: number }
  | { status: "deferred"; reason: GovernedCallDeferral }
  /** The resident's stop cut the call short, which says nothing about the entry. */
  | { status: "stopped" };

/** Asks about one entry once. `asking` tells the second, separate judgment from the first. */
export async function askAboutGround(
  context: InstructionCaptureContext,
  material: AgentMemoryGroundMaterial,
  { tip, asking }: { tip: string; asking: "first" | "second" },
): Promise<GroundAsked> {
  let askedAt: number | null = null;
  const call = await runGovernedCaptureCall({
    context,
    call: {
      captureId: `kcap_${sha256(JSON.stringify([asking, material])).slice(7, 31)}`,
      runPrefix: AGENT_MEMORY_GROUND_RUN_PREFIX,
      turnEventPrefix: AGENT_MEMORY_TURN_EVENT_PREFIX,
      stage: AGENT_MEMORY_GROUND_STAGE,
      purpose: AGENT_MEMORY_GROUND_PURPOSE,
    },
    systemPrompt: agentMemoryGroundInstruction,
    catalogEntries: [],
    sourceRevision: tip,
    request: async () => {
      askedAt = context.now().getTime();
      return agentMemoryGroundRequest(material);
    },
  });
  if (call.status === "deferred") return { status: "deferred", reason: call.reason };
  const answeredIn = askedAt === null ? 0 : context.now().getTime() - askedAt;
  if (call.status !== "assessed")
    return context.signal.aborted ? { status: "stopped" } : { status: "unanswered", answeredIn };
  try {
    const verdict = parseAgentMemoryGroundResponse(call.value, material);
    return { status: "judged", verdict, answeredIn };
  } catch {
    return { status: "unanswered", answeredIn };
  }
}
