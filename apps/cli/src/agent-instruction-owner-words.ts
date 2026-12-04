// Whether the owner's words give, or take away, one instruction of one agent (pli_713c2e93): quoted
// from the owner's app messages and agreed by an independent check to make exactly this change for
// this agent, or confirmed by a person at a terminal.
import type {
  AgentInstructionKind,
  AgentInstructionSource,
  WorkforceAgent,
} from "@lervo/agent-workforce";
import type { GroundedDurableInstruction } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  crossCheckDurableInstruction,
  type CrossCheckDurableInstruction,
} from "./durable-instruction-cross-check.js";
import { resolveOwnerRuleSource, type OwnerRuleWords } from "./durable-instruction-owner-words.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";

/** How the command finds the owner's words, checks them, and asks a person; tests give their own. */
export interface InstructionPorts {
  ownerSource: typeof resolveOwnerRuleSource;
  crossCheck: CrossCheckDurableInstruction;
  confirm: TerminalConfirmation;
  now: () => Date;
}

export const defaultInstructionPorts: InstructionPorts = {
  ownerSource: resolveOwnerRuleSource,
  crossCheck: crossCheckDurableInstruction,
  confirm: terminalConfirmation,
  now: () => new Date(),
};

/** As many of the owner's sentences as an owner rule's intake takes. */
const MAXIMUM_QUOTES = 8;

/** One instruction given to, or taken from, one agent: what the owner's words must say. */
export interface InstructionChangeRequest {
  operation: "add" | "remove";
  agent: Pick<WorkforceAgent, "agentId" | "displayName">;
  kind: AgentInstructionKind;
  text: string;
  instructionId?: string;
}

const named = ({ agent }: InstructionChangeRequest) => `${agent.displayName} (${agent.agentId})`;

/** What the independent check is asked to agree the owner's words say. */
function grounded(change: InstructionChangeRequest): GroundedDurableInstruction {
  const adding = change.operation === "add";
  return {
    disposition: "canonical",
    speechAct: "directive",
    authority: "explicit_user",
    durability: "repository",
    operation: change.operation,
    scope: { kind: "repository", paths: [] },
    // The owner may give one instruction to several agents at once, such as to every agent. A claim
    // that read as this agent's alone was judged a narrowed scope for some agents and not others,
    // so it claims only that the words apply to this agent, alone or among others (pli_b446f34d).
    title: adding
      ? `An owner ${change.kind} that applies to ${named(change)}`
      : `Retire ${named(change)}'s ${change.kind}`,
    statement: adding
      ? `This owner instruction applies to the agent ${named(change)}, whether the owner gave it to that agent alone or to it among others: ${change.text}`
      : `The agent ${named(change)}'s ${change.kind} instruction no longer applies; retire it.`,
    exceptions: [],
    risk: adding ? "low" : "high",
    conflict: "none",
    confidence: "high",
    reasonIds: [adding ? "owner_gives_agent_instruction" : "owner_retires_agent_instruction"],
  };
}

/** Throws unless the independent check agrees the owner's words make exactly this change. */
async function crossCheck(
  change: InstructionChangeRequest,
  owner: OwnerRuleWords,
  provider: "codex" | "claude",
  ports: InstructionPorts,
): Promise<void> {
  const ask = (ownerText: string, ownerTextOmitted: boolean) =>
    ports.crossCheck({
      provider,
      ownerText,
      ownerTextOmitted,
      precedingAgentTurn: owner.precedingAgentTurn,
      ownerQuotes: owner.quotes,
      replaces:
        change.operation === "remove"
          ? [
              {
                path: `agents/${change.agent.agentId}/instructions/${change.instructionId}`,
                text: change.text,
              },
            ]
          : [],
      instruction: grounded(change),
    });
  let verdict: string;
  try {
    // The whole message, never an excerpt, so the same owner words give every agent the same input
    // and the same verdict (pli_b446f34d).
    verdict = (await ask(owner.text, false)).verdict;
  } catch {
    throw new CommandFailure(
      "cross_check_unavailable",
      "The independent check of the owner's words could not run. Nothing changed.",
    );
  }
  if (verdict !== "agree")
    throw new CommandFailure(
      "cross_check_disagreed",
      `The independent check did not agree that the owner's words ${change.operation === "add" ? "give" : "take away"} this ${change.kind} for ${named(change)}. Nothing changed.`,
    );
}

/** A person at the terminal confirms the change as their own; anyone else is refused. */
async function confirmedAtTerminal(
  change: InstructionChangeRequest,
  ports: InstructionPorts,
): Promise<AgentInstructionSource> {
  const answer = await ports.confirm(
    change.operation === "add"
      ? `Give ${named(change)} this ${change.kind} as your own words?\n  ${change.text}\nType yes to confirm: `
      : `Take the ${change.kind} ${change.instructionId} away from ${named(change)} as your own decision?\n  ${change.text}\nType yes to confirm: `,
  );
  if (answer === false) throw new Error("The change was not confirmed. Nothing changed.");
  if (answer === null)
    throw new CommandFailure(
      "owner_words_missing",
      "An agent's instructions are the owner's own words. Quote them word for word with --owner-words, or run this at a terminal and confirm. Nothing changed.",
    );
  return { via: "terminal", messageIds: [], saidAt: ports.now().toISOString() };
}

/**
 * Where the owner's words for this change came from, or a refusal: quoted from the app and agreed
 * by the independent check to make exactly this change for this agent, or confirmed at a terminal.
 */
export async function ownersWords(
  root: string,
  change: InstructionChangeRequest,
  quotes: readonly string[],
  provider: "codex" | "claude" | undefined,
  ports: InstructionPorts,
): Promise<AgentInstructionSource> {
  if (quotes.length === 0) return confirmedAtTerminal(change, ports);
  if (quotes.length > MAXIMUM_QUOTES)
    throw new CommandFailure(
      "owner_words_too_many",
      `Quote at most ${MAXIMUM_QUOTES} of the owner's sentences with --owner-words. Nothing changed.`,
    );
  if (provider === undefined)
    throw new Error(
      "The owner's quoted words are checked independently; pass --provider codex or claude.",
    );
  const source = await ports.ownerSource({
    repositoryRoot: root,
    request: change.text,
    ownerWords: quotes,
    now: ports.now(),
    confirm: ports.confirm,
  });
  if (source.status === "refused")
    throw new CommandFailure(
      source.reasonId,
      "The quoted words are in no message the owner sent in the app in the last seven days. Nothing changed.",
    );
  await crossCheck(change, source.words, provider, ports);
  const turns = source.words.turns;
  return {
    via: "app",
    messageIds: turns.flatMap((turn) => (turn.messageId === null ? [] : [turn.messageId])),
    // A message whose time is not known is taken as said now, when it was checked.
    saidAt: turns.at(-1)!.saidAt ?? ports.now().toISOString(),
  };
}
