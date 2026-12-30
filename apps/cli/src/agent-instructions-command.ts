// `lervo agent instructions add|list|replace|retire` (pli_713c2e93): the owner's instructions for one
// agent, such as its persona, its focus, and its habits. Each is only ever the owner's own words,
// which `agent-instruction-owner-words.ts` checks. The agent's room block carries them, and its
// role's defaults for the kinds the owner gave none of (pli_052e709f), so each of its sessions gets
// them at start and again after every compaction.
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  addAgentInstruction,
  agentInstructionBytes,
  agentRoleDefaults,
  listAgents,
  MAXIMUM_AGENT_INSTRUCTION_BYTES,
  replaceAgentInstruction,
  retireAgentInstruction,
  type AgentInstruction,
  type AgentInstructionKind,
  type EffectiveAgentInstruction,
  type WorkforceAgent,
} from "@lervo/agent-workforce";

import {
  defaultInstructionPorts,
  ownersWords,
  type InstructionChangeRequest,
  type InstructionPorts,
} from "./agent-instruction-owner-words.js";
import { ADD_USAGE, REPLACE_USAGE, replacedText, RETIRE_USAGE } from "./agent-instruction-text.js";
import { CommandFailure, CommandUsageError } from "./command-error-output.js";
import { commandActor } from "./organization-authority.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";
import { mutateWorkforceState } from "./workforce-mutation.js";

export type { InstructionPorts } from "./agent-instruction-owner-words.js";

export const agentInstructionsUsage = [
  "  lervo agent instructions add --agent <agent-id> --kind <persona|focus|habit> (--owner-words <sentence>... --provider <codex|claude> | --text <instruction>) --revision <n> --write [--root <path>] [--json]",
  "  lervo agent instructions list --agent <agent-id> [--root <path>] [--json]",
  "  lervo agent instructions replace --agent <agent-id> --instruction <id> (--owner-words <sentence>... --provider <codex|claude> | --text <instruction>) --revision <n> --write [--root <path>] [--json]",
  "  lervo agent instructions retire --agent <agent-id> --instruction <id> [--owner-words <sentence>... --provider <codex|claude>] --revision <n> --write [--root <path>] [--json]",
].join("\n");

const KINDS: readonly AgentInstructionKind[] = ["persona", "focus", "habit"];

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
  if (agent === undefined) throw new CommandFailure("agent_not_found", "The agent does not exist.");
  return agent;
}

/**
 * The owner's instructions with their sources, then the role's defaults the agent follows for the
 * kinds the owner gave none of (pli_052e709f), and what all of them cost each session.
 */
function list(
  agent: WorkforceAgent,
  defaults: readonly EffectiveAgentInstruction[],
  json: boolean | undefined,
  io: CliIo,
): number {
  const instructions = agent.instructions ?? [];
  const roleDefaults = defaults.map(({ kind, text }) => ({ kind, text }));
  const cost = instructionCost([...instructions, ...roleDefaults]);
  io.stdout(
    json
      ? `${JSON.stringify({ agentId: agent.agentId, revision: agent.revision, instructions, roleDefaults, cost, budgetBytes: MAXIMUM_AGENT_INSTRUCTION_BYTES }, null, 2)}\n`
      : `${[
          instructions.length === 0
            ? `${agent.displayName} has no instructions from the owner.`
            : null,
          ...instructions.flatMap((item) => [
            `${item.instructionId} (${item.kind}, ${item.source.via}): ${item.text}`,
            ...(item.replaced === undefined
              ? []
              : [`  ${replacedText({ kind: item.kind, ...item.replaced })}`]),
          ]),
          ...roleDefaults.map((item) => `role default (${item.kind}): ${item.text}`),
          `${cost.bytes} of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes, about ${cost.tokens} tokens at each session start and compaction.`,
        ]
          .filter((line) => line !== null)
          .join("\n")}\n`,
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

/** The instruction `--instruction` names, or a refusal when the agent does not hold it. */
function heldInstruction({ agent, values }: ChangeContext): AgentInstruction {
  const held = agent.instructions?.find((item) => item.instructionId === values.instruction);
  if (held === undefined)
    throw new CommandFailure(
      "agent_instruction_not_found",
      `${agent.displayName} holds no instruction ${values.instruction}. Nothing changed.`,
    );
  return held;
}

/** Quoted, the owner's words are the instruction; stated at a terminal, the text is. */
const instructionText = ({ values, quotes }: ChangeContext): string =>
  (values.text ?? quotes.join("\n")).replace(/\r\n?/gu, "\n").trim();

const statesText = ({ values, quotes }: ChangeContext): boolean =>
  (values.text !== undefined) !== quotes.length > 0;

const ownerSource = (context: ChangeContext, change: InstructionChangeRequest) =>
  ownersWords(context.root, change, context.quotes, context.provider, context.ports);

/** `replaced` is the instruction this one took the place of. */
function given(context: ChangeContext, after: WorkforceAgent, replaced?: AgentInstruction): number {
  const cost = instructionCost(after.instructions ?? []);
  context.io.stdout(
    context.values.json
      ? `${JSON.stringify(replaced === undefined ? after : { ...after, replaced }, null, 2)}\n`
      : `${[
          `${after.displayName} has the instruction; its sessions get it at their next start or compaction (${cost.bytes} of ${MAXIMUM_AGENT_INSTRUCTION_BYTES} bytes, about ${cost.tokens} tokens).`,
          ...(replaced === undefined ? [] : [replacedText(replaced)]),
        ].join("\n")}\n`,
  );
  return 0;
}

async function retire(context: ChangeContext): Promise<number> {
  const { values, agent } = context;
  if (values.instruction === undefined || values.text !== undefined || values.kind !== undefined)
    throw new CommandUsageError(RETIRE_USAGE);
  const held = heldInstruction(context);
  // Retiring is the owner's decision too, about this instruction of this agent.
  await ownerSource(context, { operation: "remove", agent, kind: held.kind, held });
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

/**
 * The owner's words in the place of an instruction the agent holds (pli_bcd19156): one check of
 * both texts and one write, so a change never leaves the old text beside the new one.
 */
async function replace(context: ChangeContext): Promise<number> {
  const { values, agent } = context;
  if (values.instruction === undefined || values.kind !== undefined || !statesText(context))
    throw new CommandUsageError(REPLACE_USAGE);
  const held = heldInstruction(context);
  const text = instructionText(context);
  const source = await ownerSource(context, {
    operation: "replace",
    agent,
    kind: held.kind,
    text,
    held,
  });
  const after = await mutateWorkforceState(context.root, (recordEvent) =>
    replaceAgentInstruction({
      ...context.common,
      instructionId: held.instructionId,
      text,
      source,
      recordEvent,
    }),
  );
  return given(context, after, held);
}

async function add(context: ChangeContext): Promise<number> {
  const { values, agent } = context;
  const kind = values.kind as AgentInstructionKind | undefined;
  if (
    kind === undefined ||
    !KINDS.includes(kind) ||
    values.instruction !== undefined ||
    !statesText(context)
  )
    throw new CommandUsageError(ADD_USAGE);
  const text = instructionText(context);
  const source = await ownerSource(context, { operation: "add", agent, kind, text });
  const after = await mutateWorkforceState(context.root, (recordEvent) =>
    addAgentInstruction({ ...context.common, kind, text, source, recordEvent }),
  );
  return given(context, after);
}

const CHANGES = { add, replace, retire } as const;
const isChange = (action: string): action is keyof typeof CHANGES => Object.hasOwn(CHANGES, action);

export async function runAgentInstructionsCommand(
  args: string[],
  io: CliIo,
  ports: InstructionPorts = defaultInstructionPorts,
): Promise<number> {
  const { values, positionals } = parse(args);
  // The owner's turns, the agents, and the repository's defaults are the main checkout's; a linked
  // worktree reads them there, as instruction intake does (pli_d0c5d4ec).
  const root = (await resolveCommandRoots(resolve(io.cwd, values.root ?? "."))).evidenceRoot;
  const action = positionals.join(" ");
  if (values.agent === undefined || !(action === "list" || isChange(action)))
    throw new CommandUsageError("The agent instructions action is invalid.");
  if (values.provider !== undefined && values.provider !== "codex" && values.provider !== "claude")
    throw new CommandUsageError("Agent instructions accept --provider codex or --provider claude.");
  const agent = await readAgent(root, values.agent);
  if (action === "list")
    return list(
      agent,
      agent.origin === "lervo" ? [] : await agentRoleDefaults(root, agent),
      values.json,
      io,
    );
  if (!values.write || values.revision === undefined || !/^\d+$/u.test(values.revision))
    throw new CommandUsageError(
      "Agent instructions add, replace, and retire require the agent, revision, and --write.",
    );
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
  return CHANGES[action](context);
}
