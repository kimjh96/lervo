// A provider `SessionStart` (ADR-0562 section 4): the epoch's base block, the conversation a
// hosted agent works in, and the settlement of a resumed session's turn that no `Stop` closed.
import {
  turnEndingEventSchemaVersion,
  unobservedTurnEventSchemaVersion,
} from "@lervo/event-contract";
import { HOOK_NO_ANSWER } from "@lervo/adapter-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { inspectEventWriterCoordinate } from "@lervo/project";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { roomBlock } from "./room-context.js";
import { readSessionPromptEvidence } from "./session-prompt-evidence.js";
import { memorySessionAgent } from "./memory-session-agent.js";
import type { SessionAgent } from "./session-agent.js";
import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { TERMINAL_HOOK_BUDGET_MS, withinTerminalDeadline } from "./terminal-hook-budget.js";
import type { ParsedSessionStartInput } from "./terminal-hook-contract.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { prepareTerminalSessionStart } from "./terminal-session-start.js";
import { answerRulePart } from "./terminal-rule-part-hook.js";
import { requestOpenTerminalTurnSettlement } from "./terminal-turn-settlement.js";
import { settleOpenTurnAtCachedPrompt } from "./terminal-cached-base-turn-record.js";
import { launchTerminalTurnSettlements } from "./terminal-turn-settlement-lease.js";
import type { CliIo } from "./types.js";
import { readResumeBlock } from "./session-resume-read.js";
import { WORKSTREAM_NOT_INSPECTED } from "./terminal-degraded-context.js";

/**
 * ADR-0669: a cached-base prompt of this session after its open turn ended that turn, which is
 * recorded now instead of requested with the snapshot of this start. Opens the store only then.
 */
async function settledAtCachedPrompt(
  evidenceRoot: string,
  executionRoot: string,
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  writer: number,
): Promise<boolean> {
  if (writer < unobservedTurnEventSchemaVersion) return false;
  const storage = await openProjectStorage(evidenceRoot);
  try {
    return await settleOpenTurnAtCachedPrompt({
      root: evidenceRoot,
      executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      providerSessionDigest: terminalProviderSessionDigest(provider, input.providerSessionId),
      storage,
      now: new Date(),
    });
  } catch {
    return false;
  } finally {
    await storage.close();
  }
}

/**
 * At a session start, requests the settlement of the session's turn that no Stop closed, with
 * the checkout's snapshot taken when the worker runs, and starts the worker for every pending
 * request. Below writer schema 12 nothing can be recorded, so no request is written. A compaction
 * starts the session again inside a running turn, whose own Stop still comes, so it settles none.
 */
async function settleOnSessionStart(
  cwd: string,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedSessionStartInput, "providerSessionId" | "source">,
): Promise<boolean> {
  const { evidenceRoot, executionRoot } = await resolveTerminalRoots(cwd);
  const writer = (await inspectEventWriterCoordinate(evidenceRoot)).coordinate
    .selectedEventSchemaVersion;
  const providerSessionDigest = terminalProviderSessionDigest(provider, input.providerSessionId);
  if (
    writer >= turnEndingEventSchemaVersion &&
    input.source !== "compact" &&
    !(await settledAtCachedPrompt(evidenceRoot, executionRoot, provider, input, writer))
  )
    await requestOpenTerminalTurnSettlement({
      root: evidenceRoot,
      executionRoot,
      provider,
      providerSessionDigest,
      ending: "session_start",
      afterObservationId: null,
      transcriptEnd: null,
      now: new Date(),
    });
  return launchTerminalTurnSettlements(evidenceRoot, executionRoot);
}

/**
 * ADR-0562 section 4: the epoch's base block at a session start. Without it the next prompt still
 * delivers the full context, so a failure answers with nothing instead of blocking the session.
 */
export async function answerSessionStart(
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedSessionStartInput,
  startedAt: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  // The session's agent from its launch record, once the base block's lookup found it.
  let agent: SessionAgent | null = null;
  let roots: { evidenceRoot: string; executionRoot: string } | null = null;
  const additionalContext = await withinTerminalDeadline(
    startedAt + TERMINAL_HOOK_BUDGET_MS,
    "session_start",
    async () => {
      // The base block, its rules, and the session's epoch belong to the repository.
      const { evidenceRoot, executionRoot } = await resolveTerminalRoots(io.cwd);
      roots = { evidenceRoot, executionRoot };
      const now = new Date();
      // ADR-0693: the session's agent and conversation from its launch record, never the hook
      // process's environment; records that do not read deliver no agent's memory, and say so.
      agent = await memorySessionAgent({
        root: evidenceRoot,
        provider,
        providerSessionId: input.providerSessionId,
        occasion: "delivery",
        occurredAt: now.toISOString(),
        environment,
      });
      return prepareTerminalSessionStart({
        root: evidenceRoot,
        executionRoot,
        provider,
        session: input,
        agentId: agent?.agentId ?? null,
        conversationId: agent?.conversationId ?? null,
        deadline: startedAt + TERMINAL_HOOK_BUDGET_MS,
        now,
      });
    },
  ).catch(() => null);
  // A hosted session with an agent also learns its conversation (Lervo ADE rooms). A served
  // session start's environment is the context server's, so only the launch record says so.
  const room =
    agent === null
      ? null
      : await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "room_block", async () =>
          roomBlock(
            input.providerSessionId,
            await launchInstructions(io.cwd, provider, input, environment),
          ),
        ).catch(() => null);
  // ADR-0726 decision 0: the agent's own working state comes first, after compaction too.
  const resolved = roots as { evidenceRoot: string; executionRoot: string } | null;
  const resumed =
    resolved === null
      ? null
      : await withinTerminalDeadline(startedAt + TERMINAL_HOOK_BUDGET_MS, "resume", () =>
          readResumeBlock({
            sessionId: input.providerSessionId,
            source: input.source,
            agent,
            root: resolved.evidenceRoot,
            worktree: resolved.executionRoot,
          }),
        ).catch(() => null);
  const base =
    resumed !== null && additionalContext !== null && resumed.includes("Your plan (workstream")
      ? additionalContext.replace(`${WORKSTREAM_NOT_INSPECTED}\n`, "")
      : additionalContext;
  const context = [resumed, base, room].filter((part) => part !== null).join("\n\n");
  io.stdout(
    context.length === 0
      ? HOOK_NO_ANSWER
      : `${JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } })}\n`,
  );
  // Schema 12: a resumed session whose last turn no Stop closed settles that turn now.
  await settleOnSessionStart(io.cwd, provider, input).catch(() => false);
}

/**
 * ADR-0728: the instructions' digest the session's system prompt carries, when the hook's
 * environment names the launch that put it there; otherwise none, and the room text keeps them.
 */
async function launchInstructions(
  cwd: string,
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  environment: NodeJS.ProcessEnv,
): Promise<{ launchInstructionsDigest?: string }> {
  const { evidenceRoot } = await resolveTerminalRoots(cwd);
  const evidence = await readSessionPromptEvidence({
    evidenceRoot,
    provider,
    providerSessionId: input.providerSessionId,
    environment,
  }).catch(() => null);
  return evidence === null ? {} : { launchInstructionsDigest: evidence.instructionsDigest };
}

/** A session start's base block, or, for a part handler, its part of the rules (ADR-0719). */
export async function answerAnySessionStart(
  rulePart: number | null,
  io: CliIo,
  provider: TerminalIntegrationProvider,
  input: ParsedSessionStartInput,
  startedAt: number,
): Promise<number> {
  if (rulePart !== null) await answerRulePart(io, provider, input, rulePart);
  else await answerSessionStart(io, provider, input, startedAt);
  return 0;
}
