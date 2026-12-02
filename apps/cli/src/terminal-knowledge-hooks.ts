// Where terminal hooks deliver knowledge (ADR-0687, delivery): the session start, a tool call the
// pre-tool hook sends, and a prompt of a session whose pre-tool hook never ran. Each answers within
// its budget and fails open: a hook that cannot deliver says nothing and never blocks the session.
import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import type { KnowledgeDeliveryReading } from "@lervo/adapter-contract";
import {
  EMPTY_KNOWLEDGE_DELIVERY_SESSION,
  KNOWLEDGE_ACTION_CHARACTERS,
  KNOWLEDGE_SESSION_START_CHARACTERS,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import type { ParsedPreToolUseInput, ParsedSessionStartInput } from "./terminal-hook-contract.js";
import type { CliIo } from "./types.js";
import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import {
  deliverTerminalKnowledge,
  type TerminalKnowledgeCall,
} from "./terminal-knowledge-delivery.js";
import { readTerminalKnowledgeSession } from "./terminal-knowledge-session.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import { uncheckedProposalText } from "./knowledge-proposal-offer.js";
import { proposalContextAtCommit, proposalGateWithin } from "./terminal-proposal-gate.js";
import { memorySessionAgent } from "./memory-session-agent.js";

/**
 * Each provider's knowledge reading. The hook runtime imports only these light entries, never the
 * adapters. A provider without one, Codex today, has no pre-tool hook for knowledge, so its
 * prompts carry its rules.
 */
const readers: ReadonlyMap<string, KnowledgeDeliveryReading> = new Map([
  ["claude", claudeKnowledge],
]);

export function knowledgeReading(provider: string): KnowledgeDeliveryReading | null {
  return readers.get(provider) ?? null;
}

/** How long a knowledge hook may take before it answers with nothing. */
export const KNOWLEDGE_HOOK_BUDGET_MS = 3000;
/**
 * Answers the pre-tool hook for one tool call: the rules its scope selects as context, a deny
 * whose reason carries them, or nothing. A call that reads, writes, and acts on nothing Lervo
 * classifies still brings the rules that apply to every action.
 */
export async function answerKnowledgeHook(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  io: Pick<CliIo, "cwd" | "stdout" | "answer">,
  now: Date = new Date(),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const answer = await knowledgeHookAnswer(input, provider, io.cwd, environment, now);
  if (io.answer === undefined) io.stdout(answer);
  else io.answer(answer);
}

async function knowledgeHookAnswer(
  input: ParsedPreToolUseInput,
  provider: TerminalIntegrationProvider,
  cwd: string,
  environment: NodeJS.ProcessEnv,
  now: Date,
): Promise<string> {
  const reading = knowledgeReading(provider);
  if (reading === null) return "{}\n";
  const workingDirectory = input.workingDirectory ?? cwd;
  const deadline = performance.now() + KNOWLEDGE_HOOK_BUDGET_MS;
  // Classified before the deadline starts, so a gate that cannot finish knows what it let run.
  let calls: TerminalKnowledgeCall[] = [];
  try {
    calls = reading.toolCalls(input.toolName, input.toolInput, workingDirectory);
  } catch {
    calls = [];
  }
  const answer = await withinTerminalDeadline(deadline, async () => {
    const { evidenceRoot, executionRoot } = await resolveTerminalRoots(workingDirectory);
    // ADR-0693: the session's agent from its launch record; a served hook's environment is the
    // context server's. Records that do not read deliver no agent's rules or memory, and say so.
    const agent = await memorySessionAgent({
      root: evidenceRoot,
      provider,
      providerSessionId: input.providerSessionId,
      occasion: "delivery",
      occurredAt: now.toISOString(),
      environment,
    });
    return deliverTerminalKnowledge({
      evidenceRoot,
      executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      calls: calls.length === 0 ? [{ kind: "read", paths: [] }] : calls,
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      occasion: input.toolUseId ?? now.toISOString(),
      agentId: agent?.agentId ?? null,
      now,
      ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
      session: (current) =>
        current.preToolHookObservedAt === null
          ? { ...current, preToolHookObservedAt: now.toISOString() }
          : current,
    });
  }).catch(() => null);
  if (answer?.decision === "deny") return reading.denyAnswer(answer.text);
  // ADR-0687: a commit the gates above let run is offered the proposals it touches, in this order.
  const commit = calls.some((call) => call.kind === "action" && call.action === "commit");
  const roots = commit ? await resolveTerminalRoots(workingDirectory).catch(() => null) : null;
  const proposals = !commit
    ? null
    : roots === null
      ? uncheckedProposalText("checkout_roots_unresolved")
      : proposalContextAtCommit(
          await proposalGateWithin(deadline, {
            ...roots,
            provider,
            providerSessionId: input.providerSessionId,
            now,
          }),
        );
  const context = [answer?.decision === "context" ? answer.text : null, proposals].filter(
    (text): text is string => text !== null && text !== "",
  );
  return context.length === 0 ? "{}\n" : reading.contextAnswer(context.join("\n\n"));
}

/**
 * A session start's knowledge: the version and the `required` rules with no narrower scope. A
 * source after which the model no longer holds earlier deliveries empties the session's delivered
 * set first; a provider without a reading declares no source, so every start empties it.
 */
export async function sessionStartKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  session: ParsedSessionStartInput;
  agentId: string | null;
  conversationId?: string | null;
  deadline: number;
  now: Date;
}): Promise<string | null> {
  const resets = knowledgeReading(input.provider)?.contextResetSources ?? [input.session.source];
  const answer = await withinTerminalDeadline(input.deadline, () =>
    deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.session.providerSessionId,
      calls: [{ kind: "session_start" }],
      characterLimit: KNOWLEDGE_SESSION_START_CHARACTERS,
      occasion: `session_start:${input.now.toISOString()}`,
      agentId: input.agentId,
      conversationId: input.conversationId ?? null,
      now: input.now,
      // Only a provider whose reading can settle an observation queues one.
      ...(input.session.transcriptPath === undefined || knowledgeReading(input.provider) === null
        ? {}
        : { transcriptPath: input.session.transcriptPath }),
      session: (current) =>
        resets.includes(input.session.source)
          ? { ...current, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION }
          : current,
    }),
  ).catch(() => null);
  return answer === null || answer.decision === "none" ? null : answer.text;
}

/**
 * A prompt's knowledge, only for a session whose pre-tool hook has not run: no tool call will bring
 * its rules, so the prompt does, once each. A provider without a reading cannot say when its
 * context was compacted, so each of its prompts starts from an empty delivered set.
 */
export async function promptKnowledge(input: {
  evidenceRoot: string;
  executionRoot: string;
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  agentId: string | null;
  transcriptPath?: string;
  deadline: number;
  now: Date;
}): Promise<string | null> {
  const reading = knowledgeReading(input.provider);
  const answer = await withinTerminalDeadline(input.deadline, async () => {
    const current = await readTerminalKnowledgeSession(
      input.evidenceRoot,
      input.provider,
      input.providerSessionId,
    );
    if (current.preToolHookObservedAt !== null) return null;
    return deliverTerminalKnowledge({
      evidenceRoot: input.evidenceRoot,
      executionRoot: input.executionRoot,
      provider: input.provider,
      providerSessionId: input.providerSessionId,
      calls: [{ kind: "prompt" }],
      characterLimit: KNOWLEDGE_ACTION_CHARACTERS,
      occasion: `prompt:${input.now.toISOString()}`,
      agentId: input.agentId,
      now: input.now,
      ...(input.transcriptPath === undefined || reading === null
        ? {}
        : { transcriptPath: input.transcriptPath }),
      session: (stored) =>
        reading === null ? { ...stored, ...EMPTY_KNOWLEDGE_DELIVERY_SESSION } : stored,
    });
  }).catch(() => null);
  return answer === null || answer.decision === "none" ? null : answer.text;
}
