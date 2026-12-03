// `lervo agent instructions add|list|retire` (pli_713c2e93): the owner's instructions for one
// agent, such as its persona, its focus, and its habits. Each is only ever the owner's own words:
// an agent quotes them from the owner's app messages, checked as intake checks an owner rule, or a
// person at a terminal states them and says yes. The agent's room block carries them, so each of
// its sessions gets them at start and again after every compaction.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  addAgentInstruction,
  agentInstructionBytes,
  listAgents,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  retireAgentInstruction,
  type AgentInstructionKind,
  type AgentInstructionSource,
} from "@lervo/agent-workforce";

import { CommandFailure } from "./command-error-output.js";
import { resolveOwnerRuleSource } from "./durable-instruction-owner-words.js";
import { commandActor } from "./organization-authority.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import type { CliIo } from "./types.js";
import { mutateWorkforceState } from "./workforce-mutation.js";

export const agentInstructionsUsage = [
  "  lervo agent instructions add --agent <agent-id> --kind <persona|focus|habit> (--owner-words <sentence>... | --text <instruction>) --revision <n> --write [--root <path>] [--json]",
  "  lervo agent instructions list --agent <agent-id> [--root <path>] [--json]",
  "  lervo agent instructions retire --agent <agent-id> --instruction <id> [--owner-words <sentence>...] --revision <n> --write [--root <path>] [--json]",
].join("\n");

/** How the command finds the owner's words and asks a person; tests give their own. */
export interface InstructionPorts {
  ownerSource: typeof resolveOwnerRuleSource;
  confirm: TerminalConfirmation;
  now: () => Date;
}

const defaultPorts: InstructionPorts = {
  ownerSource: resolveOwnerRuleSource,
  confirm: terminalConfirmation,
  now: () => new Date(),
};

const KINDS: readonly AgentInstructionKind[] = ["persona", "focus", "habit"];

/** Where the words came from, or a refusal: quoted from the app, or stated at a terminal. */
async function ownersWords(
  root: string,
  request: string,
  quotes: readonly string[],
  ports: InstructionPorts,
): Promise<AgentInstructionSource> {
  const source = await ports.ownerSource({
    repositoryRoot: root,
    request,
    ownerWords: quotes,
    now: ports.now(),
    confirm: ports.confirm,
  });
  if (source.status === "refused")
    throw new CommandFailure(
      source.reasonId,
      source.reasonId === "owner_words_not_found"
        ? "The quoted words are in no message the owner sent in the app in the last seven days. Nothing changed."
        : "An agent's instructions are the owner's own words. Quote them word for word with --owner-words, or run this at a terminal and confirm. Nothing changed.",
    );
  const turns = source.words.turns;
  return {
    via: turns.some((turn) => turn.via === "app") ? "app" : "terminal",
    messageIds: turns.flatMap((turn) => (turn.messageId === null ? [] : [turn.messageId])),
    // A message whose time is not known is taken as said now, when it was checked.
    saidAt: turns.at(-1)!.saidAt ?? ports.now().toISOString(),
  };
}

/** The bytes and the rough tokens the instructions add to each session start and compaction. */
export function instructionCost(texts: readonly { text: string }[]): {
  bytes: number;
  tokens: number;
} {
  const bytes = agentInstructionBytes(texts);
  // A Korean syllable is about one token and three bytes; ASCII is about four bytes a token.
  const tokens = texts.reduce(
    (sum, { text }) =>
      sum +
      [...text].reduce(
        (count, character) => count + (character.charCodeAt(0) > 0x7f ? 1 : 0.25),
        0,
      ),
    0,
  );
  return { bytes, tokens: Math.ceil(tokens) };
}

export async function runAgentInstructionsCommand(
  args: string[],
  io: CliIo,
  ports: InstructionPorts = defaultPorts,
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      kind: { type: "string" },
      instruction: { type: "string" },
      revision: { type: "string" },
      "owner-words": { type: "string", multiple: true },
      text: { type: "string" },
      write: { type: "boolean" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const root = resolve(io.cwd, values.root ?? ".");
  const action = positionals.join(" ");
  if (values.agent === undefined || !["add", "list", "retire"].includes(action))
    throw new Error(`The agent instructions action is invalid.\n${agentInstructionsUsage}`);
  if (action === "list") {
    const agent = (await listAgents(root, { readOnly: true })).find(
      (candidate) => candidate.agentId === values.agent,
    );
    if (agent === undefined) throw new Error("The agent does not exist.");
    const instructions = agent.instructions ?? [];
    const cost = instructionCost(instructions);
    io.stdout(
      values.json
        ? `${JSON.stringify({ agentId: agent.agentId, revision: agent.revision, instructions, cost, budgetBytes: MAXIMUM_AGENT_INSTRUCTION_BYTES }, null, 2)}\n`
        : instructions.length === 0
          ? `${agent.displayName} has no instructions from the owner.\n`
          : `${[
              ...instructions.map(
                (item) => `${item.instructionId} (${item.kind}, ${item.source.via}): ${item.text}`,
              ),
              `${cost.bytes} of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes, about ${cost.tokens} tokens at each session start and compaction.`,
            ].join("\n")}\n`,
    );
    return 0;
  }
  const quotes = values["owner-words"] ?? [];
  if (!values.write || values.revision === undefined || !/^\d+$/u.test(values.revision))
    throw new Error("Agent instructions add and retire require the agent, revision, and --write.");
  const actorAgentId = commandActor();
  const common = {
    repositoryRoot: root,
    agentId: values.agent,
    expectedRevision: Number(values.revision),
    ...(actorAgentId === undefined ? {} : { actorAgentId }),
  };
  if (action === "retire") {
    if (values.instruction === undefined || values.text !== undefined || values.kind !== undefined)
      throw new Error("Agent instructions retire requires --instruction and no --text or --kind.");
    // Retiring is the owner's decision too: their quoted words, or a yes at a terminal.
    await ownersWords(root, `Retire instruction ${values.instruction}.`, quotes, ports);
    const agent = await mutateWorkforceState(root, (recordEvent) =>
      retireAgentInstruction({ ...common, instructionId: values.instruction!, recordEvent }),
    );
    io.stdout(
      values.json
        ? `${JSON.stringify(agent, null, 2)}\n`
        : `${agent.displayName} no longer has instruction ${values.instruction}.\n`,
    );
    return 0;
  }
  const kind = values.kind as AgentInstructionKind | undefined;
  if (
    kind === undefined ||
    !KINDS.includes(kind) ||
    values.instruction !== undefined ||
    (values.text !== undefined) === quotes.length > 0
  )
    throw new Error(
      "Agent instructions add requires --kind persona, focus, or habit, and either --owner-words or --text.",
    );
  // Quoted, the owner's words are the instruction; stated at a terminal, the text is.
  const text = (values.text ?? quotes.join("\n")).replace(/\r\n?/gu, "\n").trim();
  const source = await ownersWords(root, text, quotes, ports);
  const agent = await mutateWorkforceState(root, (recordEvent) =>
    addAgentInstruction({ ...common, kind, text, source, recordEvent }),
  );
  const cost = instructionCost(agent.instructions ?? []);
  io.stdout(
    values.json
      ? `${JSON.stringify(agent, null, 2)}\n`
      : `${agent.displayName} has the instruction; its sessions get it at their next start or compaction (${cost.bytes} of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes, about ${cost.tokens} tokens).\n`,
  );
  return 0;
}
