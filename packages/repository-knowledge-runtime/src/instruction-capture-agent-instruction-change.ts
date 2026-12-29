import {
  addAgentInstruction,
  replaceAgentInstruction,
  type AgentInstruction,
  type AgentInstructionKind,
  type AgentInstructionSource,
  type WorkforceAgent,
} from "@lervo/agent-workforce";
import { messageText } from "@lervo/message-catalog";
import { recordEffectNotice } from "@lervo/project";
import type { HeldInstructionEffect } from "@lervo/repository-knowledge";

/** One owner instruction the independent check agreed on, and what it does to what is held. */
interface AgreedOwnerInstruction {
  root: string;
  captureId: string;
  /** The agent as the check read it; one that changed since is not written. */
  agent: WorkforceAgent;
  kind: AgentInstructionKind;
  text: string;
  source: AgentInstructionSource;
  effect: HeldInstructionEffect;
  now: Date;
}

export type KeptOwnerInstruction =
  { outcome: "agent_instruction" | "covered" } | { deferred: string };

const codeOf = (error: unknown): string =>
  (error as { code?: unknown } | null)?.code?.toString() ?? "agent_instruction_unwritten";

/** Quoted for bash and zsh on one line, as a notice keeps no line feed. */
const shellText = (text: string) =>
  `$'${text.replace(/[\\']/gu, "\\$&").replace(/\n/gu, "\\n").replace(/\t/gu, "\\t")}'`;

const refused = (agent: WorkforceAgent, code: string) =>
  messageText("agentInstruction.notChanged.refused", { agent: agent.displayName, code });

const listCommand = (agent: WorkforceAgent) =>
  `lervo agent instructions list --agent ${agent.agentId}`;

function notice(
  input: AgreedOwnerInstruction,
  told: { effect: string; instructionIds: string[]; reason: string; undo: string },
): Promise<void> {
  return recordEffectNotice(input.root, {
    noticeId: `owner_instruction_agent:${input.captureId}`,
    occurredAt: input.now.toISOString(),
    effect: told.effect,
    targets: [input.agent.agentId, ...told.instructionIds],
    reason: told.reason,
    crossCheck: { reviewers: [messageText("agentInstruction.reviewer")], verdict: "agreed" },
    undo: told.undo,
  });
}

/** The words change what the agent holds, but nothing was written: the owner is told why. */
async function leaveUnchanged(
  input: AgreedOwnerInstruction,
  reason: string,
  instructionIds: string[] = [],
): Promise<KeptOwnerInstruction> {
  try {
    await notice(input, {
      effect: "owner_instruction_not_changed",
      instructionIds,
      reason,
      undo: listCommand(input.agent),
    });
  } catch {
    // Nobody would hear that nothing changed, so the words wait for another try.
    return { deferred: "effect_notice_unwritten" };
  }
  return { outcome: "agent_instruction" };
}

async function add(input: AgreedOwnerInstruction): Promise<KeptOwnerInstruction | null> {
  const { root, agent, kind, text, source, now } = input;
  let added: WorkforceAgent;
  try {
    added = await addAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      kind,
      text,
      source,
      now,
    });
  } catch {
    // A full budget, an agent that changed meanwhile, or bytes the agent refuses: it stays a rule.
    return null;
  }
  const kept = added.instructions?.at(-1);
  await notice(input, {
    effect: "owner_instruction_to_agent",
    instructionIds: kept === undefined ? [] : [kept.instructionId],
    reason: messageText("agentInstruction.added", { kind, agent: agent.displayName }),
    undo:
      kept === undefined
        ? listCommand(agent)
        : `lervo agent instructions retire --agent ${agent.agentId} --instruction ${kept.instructionId} --revision ${added.revision} --write`,
  }).catch(() => undefined);
  return { outcome: "agent_instruction" };
}

/** Puts the new text in the place of `old`, and keeps `old` readable in the notice's undo. */
async function replace(
  input: AgreedOwnerInstruction,
  old: AgentInstruction,
): Promise<KeptOwnerInstruction> {
  const { root, agent, text, source, now } = input;
  const at = (agent.instructions ?? []).indexOf(old);
  const put = (from: WorkforceAgent, instructionId: string, given: typeof source, words: string) =>
    replaceAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: from.revision,
      instructionId,
      text: words,
      source: given,
      now,
    });
  let changed: WorkforceAgent;
  try {
    changed = await put(agent, old.instructionId, source, text);
  } catch (error) {
    const code = codeOf(error);
    // The agent changed while the check ran: what it holds now is judged again.
    if (code === "agent_state_conflict") return { deferred: code };
    return leaveUnchanged(input, refused(agent, code), [old.instructionId]);
  }
  const kept = changed.instructions![at]!;
  try {
    await notice(input, {
      effect: "owner_instruction_replaced",
      instructionIds: [kept.instructionId, old.instructionId],
      reason: messageText("agentInstruction.replaced", {
        kind: kept.kind,
        agent: agent.displayName,
      }),
      undo: `lervo agent instructions replace --agent ${agent.agentId} --instruction ${kept.instructionId} --text ${shellText(old.text)} --revision ${changed.revision} --write`,
    });
  } catch {
    // The undo is the only copy of the old text, so without it the old text goes back.
    await put(changed, kept.instructionId, old.source, old.text);
    return leaveUnchanged(input, refused(agent, "agent_instruction_undo_unwritten"), [
      old.instructionId,
    ]);
  }
  return { outcome: "agent_instruction" };
}

/**
 * Writes one agreed instruction on its agent and names it in the after-the-fact notice. Null when
 * the agent cannot take an added one, which then stays a rule. Words that change what the agent
 * holds never become a rule for every agent: they change that one instruction, or nothing.
 */
export async function keepOwnerInstruction(
  input: AgreedOwnerInstruction,
): Promise<KeptOwnerInstruction | null> {
  const { effect } = input;
  if (effect.effect === "replaces") {
    const { instructionId } = effect;
    const old = input.agent.instructions?.find((held) => held.instructionId === instructionId);
    return old === undefined ? { deferred: "agent_state_conflict" } : replace(input, old);
  }
  if (effect.effect === "already_held") return { outcome: "covered" };
  if (effect.effect === "unclear")
    return leaveUnchanged(
      input,
      messageText("agentInstruction.notChanged.unclear", { agent: input.agent.displayName }),
    );
  return add(input);
}
