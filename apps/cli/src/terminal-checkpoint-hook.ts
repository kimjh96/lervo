// The hooks that take a session's checkpoint (ADR-0726 decision 0): `PreCompact`, before the
// provider compacts the context, and every `Stop`. The hook only records where the session is
// (ADR-0542): its agent, its checkout, and the provider's own last message. Reading the transcript
// for the last commands runs in the full CLI, started detached. A checkpoint is never a reason to
// hold a turn or a compaction: it runs within a short deadline, and a miss keeps the previous one.
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { launchDetachedKnowledgeWorker } from "./detached-knowledge-worker.js";
import {
  CHECKPOINT_MESSAGE_CHARACTERS,
  sessionCheckpointDirectory,
  writeSessionCheckpoint,
} from "./session-checkpoint.js";
import { lookUpSessionAgent } from "./session-agent.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { ParsedPreCompactInput } from "./terminal-hook-contract.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { terminalWorkerEntry } from "./terminal-worker-entry.js";
import type { CliIo } from "./types.js";

/** How long a checkpoint may take out of a hook's budget. */
export const CHECKPOINT_BUDGET_MS = 2_000;

/** The full CLI's arguments that complete a checkpoint from its transcript. */
export function checkpointCompletionArguments(sessionId: string, transcriptPath: string): string[] {
  return ["terminal", "checkpoint", "--session", sessionId, "--transcript", transcriptPath];
}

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
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(io.cwd);
    const lookup = await lookUpSessionAgent(provider, input.providerSessionId, environment);
    const message = input.lastAssistantMessage?.trim();
    await writeSessionCheckpoint(
      {
        schemaVersion: 1,
        provider,
        sessionId: input.providerSessionId,
        agentId: lookup.status === "agent" ? lookup.agent.agentId : null,
        worktree: executionRoot,
        at: new Date().toISOString(),
        trigger,
        lastMessage:
          message === undefined || message === ""
            ? null
            : [...message].slice(0, CHECKPOINT_MESSAGE_CHARACTERS).join(""),
        commands: [],
        background: [],
        records: [],
      },
      sessionCheckpointDirectory(environment),
    );
    // Only a Claude transcript is decoded; a Codex checkpoint keeps the hook's last message.
    if (provider !== "claude" || input.transcriptPath === undefined) return true;
    const entry = await terminalWorkerEntry(evidenceRoot).catch(() => null);
    if (entry !== null)
      await launchDetachedKnowledgeWorker({
        root: evidenceRoot,
        entry,
        args: checkpointCompletionArguments(input.providerSessionId, input.transcriptPath),
      });
    return true;
  }).catch(() => false);
}

/**
 * `PreCompact` answers nothing; it only writes where the session stands. A subagent's compaction
 * says nothing about that, so it writes nothing (ADR-0941).
 */
export async function answerPreCompact(
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedPreCompactInput,
  startedAt: number,
): Promise<number> {
  if (input.subagentId === undefined)
    await takeSessionCheckpoint(io, provider, input, "pre_compact", startedAt);
  io.stdout(HOOK_NO_ANSWER);
  return 0;
}
