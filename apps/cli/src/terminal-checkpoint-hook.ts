// The hooks that take a session's checkpoint (ADR-0726 decision 0): `PreCompact`, before the
// provider compacts the context, and every `Stop`. A checkpoint is never a reason to hold a turn
// or a compaction: it runs within a short deadline, and a miss keeps the previous one.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { captureSessionCheckpoint } from "./session-checkpoint-capture.js";
import { lookUpSessionAgent } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { ParsedPreCompactInput } from "./terminal-hook-contract.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

/** How long a checkpoint may take out of a hook's budget. */
export const CHECKPOINT_BUDGET_MS = 2_000;

export async function takeSessionCheckpoint(
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: {
    readonly providerSessionId: string;
    readonly transcriptPath?: string;
    readonly lastAssistantMessage?: string | null;
  },
  trigger: "stop" | "pre_compact",
  startedAt: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return withinTerminalDeadline(startedAt + CHECKPOINT_BUDGET_MS, "checkpoint", async () => {
    const { executionRoot } = await resolveTerminalRoots(io.cwd);
    const lookup = await lookUpSessionAgent(provider, input.providerSessionId, environment);
    await captureSessionCheckpoint({
      provider,
      sessionId: input.providerSessionId,
      agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
      worktree: executionRoot,
      trigger,
      ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
      ...(typeof input.lastAssistantMessage === "string"
        ? { lastAssistantMessage: input.lastAssistantMessage }
        : {}),
    });
    return true;
  }).catch(() => false);
}

/** `PreCompact` answers nothing; it only writes where the session stands. */
export async function answerPreCompact(
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedPreCompactInput,
  startedAt: number,
): Promise<number> {
  await takeSessionCheckpoint(io, provider, input, "pre_compact", startedAt);
  io.stdout("{}\n");
  return 0;
}
