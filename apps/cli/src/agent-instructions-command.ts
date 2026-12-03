// `lervo agent instructions add|list|retire` (pli_713c2e93): the owner's instructions for one
// agent, such as its persona, its focus, and its habits. Each is only ever the owner's own words:
// an agent quotes them from the owner's app messages, and an independent check must agree that
// those words give, or take away, this instruction for this agent; or a person at a terminal
// states them and says yes. The agent's room block carries them, so each of its sessions gets them
// at start and again after every compaction.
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
  type WorkforceAgent,
} from "@lervo/agent-workforce";
import type { GroundedDurableInstruction } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import {
  crossCheckDurableInstruction,
  type CrossCheckDurableInstruction,
} from "./durable-instruction-cross-check.js";
import { resolveOwnerRuleSource, type OwnerRuleWords } from "./durable-instruction-owner-words.js";
import { commandActor } from "./organization-authority.js";
import { terminalConfirmation, type TerminalConfirmation } from "./terminal-confirmation.js";
import type { CliIo } from "./types.js";
import { mutateWorkforceState } from "./workforce-mutation.js";

export const agentInstructionsUsage = [
  "  lervo agent instructions add --agent <agent-id> --kind <persona|focus|habit> (--owner-words <sentence>... --provider <codex|claude> | --text <instruction>) --revision <n> --write [--root <path>] [--json]",
  "  lervo agent instructions list --agent <agent-id> [--root <path>] [--json]",
  "  lervo agent instructions retire --agent <agent-id> --instruction <id> [--owner-words <sentence>... --provider <codex|claude>] --revision <n> --write [--root <path>] [--json]",
].join("\n");

/** How the command finds the owner's words, checks them, and asks a person; tests give their own. */
export interface InstructionPorts {
  ownerSource: typeof resolveOwnerRuleSource;
  crossCheck: CrossCheckDurableInstruction;
  confirm: TerminalConfirmation;
  now: () => Date;
}

const defaultPorts: InstructionPorts = {
  ownerSource: resolveOwnerRuleSource,
  crossCheck: crossCheckDurableInstruction,
  confirm: terminalConfirmation,
  now: () => new Date(),
};

const KINDS: readonly AgentInstructionKind[] = ["persona", "focus", "habit"];
/** As many of the owner's sentences as an owner rule's intake takes. */
const MAXIMUM_QUOTES = 8;

/** One instruction given to, or taken from, one agent: what the owner's words must say. */
interface InstructionChangeRequest {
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
    title: adding
      ? `${named(change)}'s ${change.kind}`
      : `Retire ${named(change)}'s ${change.kind}`,
    statement: adding
      ? `For the agent ${named(change)} alone, as its ${change.kind}: ${change.text}`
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
    verdict = (await ask(owner.excerpt ?? owner.text, owner.excerpt !== null)).verdict;
    if (verdict === "unclear" && owner.excerpt !== null)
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
async function ownersWords(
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

function parse(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      agent: { type: "string" },
      kind: { type: "string" },
      instruction: { type: "string" },
      revision: { type: "string" },
      "owner-words": { type: "string", multiple: true },
      provider: { type: "string" },
      text: { type: "string" },
      write: { type: "boolean" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}
type Values = ReturnType<typeof parse>["values"];

async function readAgent(root: string, agentId: string): Promise<WorkforceAgent> {
  const agent = (await listAgents(root, { readOnly: true })).find(
    (candidate) => candidate.agentId === agentId,
  );
  if (agent === undefined) throw new Error("The agent does not exist.");
  return agent;
}

function list(agent: WorkforceAgent, json: boolean | undefined, io: CliIo): number {
  const instructions = agent.instructions ?? [];
  const cost = instructionCost(instructions);
  io.stdout(
    json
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

interface ChangeContext {
  root: string;
  agent: WorkforceAgent;
  values: Values;
  quotes: readonly string[];
  provider: "codex" | "claude" | undefined;
  common: {
    repositoryRoot: string;
    agentId: string;
    expectedRevision: number;
    actorAgentId?: string;
  };
  io: CliIo;
  ports: InstructionPorts;
}

async function retire(context: ChangeContext): Promise<number> {
  const { values, agent } = context;
  if (values.instruction === undefined || values.text !== undefined || values.kind !== undefined)
    throw new Error("Agent instructions retire requires --instruction and no --text or --kind.");
  const held = agent.instructions?.find((item) => item.instructionId === values.instruction);
  if (held === undefined)
    throw new CommandFailure(
      "agent_instruction_not_found",
      `${agent.displayName} holds no instruction ${values.instruction}. Nothing changed.`,
    );
  // Retiring is the owner's decision too, about this instruction of this agent.
  await ownersWords(
    context.root,
    {
      operation: "remove",
      agent,
      kind: held.kind,
      text: held.text,
      instructionId: held.instructionId,
    },
    context.quotes,
    context.provider,
    context.ports,
  );
  const after = await mutateWorkforceState(context.root, (recordEvent) =>
    retireAgentInstruction({ ...context.common, instructionId: held.instructionId, recordEvent }),
  );
  context.io.stdout(
    values.json
      ? `${JSON.stringify(after, null, 2)}\n`
      : `${after.displayName} no longer has instruction ${held.instructionId}.\n`,
  );
  return 0;
}

async function add(context: ChangeContext): Promise<number> {
  const { values, quotes, agent } = context;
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
  const source = await ownersWords(
    context.root,
    { operation: "add", agent, kind, text },
    quotes,
    context.provider,
    context.ports,
  );
  const after = await mutateWorkforceState(context.root, (recordEvent) =>
    addAgentInstruction({ ...context.common, kind, text, source, recordEvent }),
  );
  const cost = instructionCost(after.instructions ?? []);
  context.io.stdout(
    values.json
      ? `${JSON.stringify(after, null, 2)}\n`
      : `${after.displayName} has the instruction; its sessions get it at their next start or compaction (${cost.bytes} of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes, about ${cost.tokens} tokens).\n`,
  );
  return 0;
}

export async function runAgentInstructionsCommand(
  args: string[],
  io: CliIo,
  ports: InstructionPorts = defaultPorts,
): Promise<number> {
  const { values, positionals } = parse(args);
  const root = resolve(io.cwd, values.root ?? ".");
  const action = positionals.join(" ");
  if (values.agent === undefined || !["add", "list", "retire"].includes(action))
    throw new Error(`The agent instructions action is invalid.\n${agentInstructionsUsage}`);
  if (values.provider !== undefined && values.provider !== "codex" && values.provider !== "claude")
    throw new Error("Agent instructions accept --provider codex or --provider claude.");
  const agent = await readAgent(root, values.agent);
  if (action === "list") return list(agent, values.json, io);
  if (!values.write || values.revision === undefined || !/^\d+$/u.test(values.revision))
    throw new Error("Agent instructions add and retire require the agent, revision, and --write.");
  const actorAgentId = commandActor();
  const context: ChangeContext = {
    root,
    agent,
    values,
    quotes: values["owner-words"] ?? [],
    provider: values.provider,
    common: {
      repositoryRoot: root,
      agentId: values.agent,
      expectedRevision: Number(values.revision),
      ...(actorAgentId === undefined ? {} : { actorAgentId }),
    },
    io,
    ports,
  };
  return action === "retire" ? retire(context) : add(context);
}
