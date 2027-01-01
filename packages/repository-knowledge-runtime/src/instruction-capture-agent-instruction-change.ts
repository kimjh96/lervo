import {
  addAgentInstruction,
  replaceAgentInstruction,
  type AgentInstruction,
  type AgentInstructionKind,
  type AgentInstructionSource,
  type WorkforceAgent,
} from "@lervo/agent-workforce";
import { messageText } from "@lervo/message-catalog";
import { EFFECT_NOTICE_UNDO_LENGTH, recordEffectNotice } from "@lervo/project";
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
  input: Pick<AgreedOwnerInstruction, "root" | "captureId" | "agent" | "now">,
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
function leaveUnchanged(
  input: Pick<AgreedOwnerInstruction, "root" | "captureId" | "agent" | "now">,
  reason: string,
  instructionIds: string[] = [],
): Promise<KeptOwnerInstruction> {
  return told(
    notice(input, {
      effect: "owner_instruction_not_changed",
      instructionIds,
      reason,
      undo: listCommand(input.agent),
    }),
  );
}

/** Tells the owner what was written; words whose notice is not kept yet wait and tell it later. */
async function told(written: Promise<void>): Promise<KeptOwnerInstruction> {
  try {
    await written;
  } catch {
    return { deferred: "effect_notice_unwritten" };
  }
  return { outcome: "agent_instruction" };
}

/** Names what these words put on the agent, and the command that takes it back. */
function tellKept(
  input: Pick<AgreedOwnerInstruction, "root" | "captureId" | "now">,
  agent: WorkforceAgent,
  kept: AgentInstruction,
): Promise<KeptOwnerInstruction> {
  const { kind, instructionId, replaced } = kept;
  const at = `--agent ${agent.agentId} --instruction ${instructionId}`;
  const change = `--revision ${agent.revision} --write`;
  const tell = (undo: string) =>
    notice(
      { ...input, agent },
      {
        effect:
          replaced === undefined ? "owner_instruction_to_agent" : "owner_instruction_replaced",
        instructionIds: [instructionId, ...(replaced ? [replaced.instructionId] : [])],
        reason: messageText(
          replaced === undefined ? "agentInstruction.added" : "agentInstruction.replaced",
          { kind, agent: agent.displayName },
        ),
        undo,
      },
    );
  if (replaced === undefined) return told(tell(`lervo agent instructions retire ${at} ${change}`));
  const back = `lervo agent instructions replace ${at} --text=${shellText(replaced.text)} ${change}`;
  // The agent keeps the old text and the list shows it, so an undo too long to write names the list.
  return told(tell(back.length > EFFECT_NOTICE_UNDO_LENGTH ? listCommand(agent) : back));
}

/**
 * Tells what this same capture already wrote on the agent, when an earlier try ended before the
 * owner was told. What was taken off the agent since stays off it, and the owner is told that.
 * Null when it wrote nothing there.
 */
export function tellKeptBefore(
  input: Pick<AgreedOwnerInstruction, "root" | "captureId" | "agent" | "now">,
): Promise<KeptOwnerInstruction> | null {
  const kept = input.agent.instructions?.find(({ captureId }) => captureId === input.captureId);
  if (kept !== undefined) return tellKept(input, input.agent, kept);
  if (!input.agent.endedInstructionCaptures?.includes(input.captureId)) return null;
  return leaveUnchanged(
    input,
    messageText("agentInstruction.notChanged.takenAway", { agent: input.agent.displayName }),
  );
}

/** Refusals that pass by themselves: the words wait and are judged again. */
const PASSING = new Set(["agent_event_unknown", "agent_state_conflict", "workforce_busy"]);

async function add(input: AgreedOwnerInstruction): Promise<KeptOwnerInstruction | null> {
  const { root, captureId, agent, kind, text, source, now } = input;
  let added: WorkforceAgent;
  try {
    added = await addAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      kind,
      text,
      source,
      captureId,
      now,
    });
  } catch (error) {
    const code = codeOf(error);
    // A full budget, or bytes the agent refuses: it stays a rule.
    return PASSING.has(code) ? { deferred: code } : null;
  }
  return tellKept(input, added, added.instructions!.at(-1)!);
}

/** Puts the new text in the place of `old`, which the agent keeps beside it. */
async function replace(
  input: AgreedOwnerInstruction,
  old: AgentInstruction,
): Promise<KeptOwnerInstruction> {
  const { root, captureId, agent, text, source, now } = input;
  // Words can be judged long after they were said, and newer ones first.
  if (Date.parse(old.source.saidAt) > Date.parse(source.saidAt))
    return leaveUnchanged(
      input,
      messageText("agentInstruction.notChanged.saidLater", { agent: agent.displayName }),
      [old.instructionId],
    );
  const at = (agent.instructions ?? []).indexOf(old);
  let changed: WorkforceAgent;
  try {
    changed = await replaceAgentInstruction({
      repositoryRoot: root,
      agentId: agent.agentId,
      expectedRevision: agent.revision,
      instructionId: old.instructionId,
      text,
      source,
      captureId,
      now,
    });
  } catch (error) {
    const code = codeOf(error);
    return PASSING.has(code)
      ? { deferred: code }
      : leaveUnchanged(input, refused(agent, code), [old.instructionId]);
  }
  return tellKept(input, changed, changed.instructions![at]!);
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
