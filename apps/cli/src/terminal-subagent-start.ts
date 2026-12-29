// ADR-0941: a session start or compaction that runs inside a subagent. Its context is not the
// session's: it holds neither what the session was told nor the session's own work, so the start
// answers for the subagent alone and leaves the session's state, epoch, and checkpoint as they are.
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { memorySessionAgent } from "./memory-session-agent.js";
import { prepareTerminalBaseParts } from "./terminal-degraded-context.js";
import { TERMINAL_HOOK_BUDGET_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { answerLimit, knowledgeReading } from "./terminal-knowledge-reading.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { sessionStartKnowledge } from "./terminal-session-knowledge.js";
import { withoutBookkeeping } from "./terminal-session-start.js";
import type { CliIo } from "./types.js";

export type SubagentStartInput = ParsedSessionStartInput & { subagentId: string };

/** Whether a start runs inside a subagent, whose context is its own. */
export const startsSubagent = (input: ParsedSessionStartInput): input is SubagentStartInput =>
  input.subagentId !== undefined;

const SEPARATOR = "\n\n";

/**
 * The start with the transcript that records the subagent, where what this answer delivers will
 * show. Without a known one the start names none, so no observation waits on the session's.
 */
function inOwnTranscript(
  provider: TerminalIntegrationProvider,
  input: SubagentStartInput,
): SubagentStartInput {
  const { transcriptPath, ...start } = input;
  const own =
    transcriptPath === undefined
      ? null
      : (knowledgeReading(provider)?.subagentTranscript?.(transcriptPath, input.subagentId) ??
        null);
  return own === null ? start : { ...start, transcriptPath: own };
}

/**
 * The repository's base lines, then the knowledge the subagent's emptied context needs, in the
 * room those lines leave. Rules that do not fit come with the subagent's next tool calls.
 */
async function subagentStartText(
  cwd: string,
  provider: TerminalIntegrationProvider,
  input: SubagentStartInput,
  deadline: number,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const now = new Date();
  // As at a session's start, the deadline over these reads ends before knowledge is delivered.
  const within = <T>(read: () => Promise<T>) =>
    withinTerminalDeadline(deadline, "subagent_start", read);
  const { evidenceRoot, executionRoot } = await within(() => resolveTerminalRoots(cwd));
  // The base, the agent, and the knowledge fail apart: the start still brings the others, or says
  // that no knowledge came.
  const [base, agent] = await Promise.all([
    within(async () => {
      const { lines } = await prepareTerminalBaseParts(evidenceRoot, deadline, executionRoot);
      return withoutBookkeeping(lines).join(SEPARATOR);
    }).catch(() => null),
    // A subagent works for the session's agent, whose memory its tool calls bring too (ADR-0693).
    within(() =>
      memorySessionAgent({
        root: evidenceRoot,
        provider,
        providerSessionId: input.providerSessionId,
        occasion: "delivery",
        occurredAt: now.toISOString(),
        environment,
      }),
    ).catch(() => null),
  ]);
  const baseRoom = base === null ? 0 : base.length + SEPARATOR.length;
  const knowledge = await sessionStartKnowledge({
    evidenceRoot,
    executionRoot,
    provider,
    session: inOwnTranscript(provider, input),
    agentId: agent?.agentId ?? null,
    conversationId: agent?.conversationId ?? null,
    characterLimit: Math.max(0, answerLimit(provider) - baseRoom),
    deadline,
    now,
  });
  const parts = [base, knowledge].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(SEPARATOR);
}

/** Answers a start inside a subagent; a failure answers nothing and never blocks it. */
export async function answerSubagentStart(
  io: Pick<CliIo, "cwd" | "stdout">,
  provider: TerminalIntegrationProvider,
  input: SubagentStartInput,
  startedAt: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const deadline = startedAt + TERMINAL_HOOK_BUDGET_MS;
  const text = await subagentStartText(io.cwd, provider, input, deadline, environment).catch(
    () => null,
  );
  io.stdout(
    text === null
      ? HOOK_NO_ANSWER
      : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } })}\n`,
  );
}
