import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_WAIT_EVENTS,
  agentMemoryItemId,
  canonicalJson,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryRef,
  type AgentMemoryWaitEvent,
} from "@lervo/repository-knowledge";
import {
  AgentMemoryError,
  agentMemoryAnchorOf,
  agentMemoryEvidenceOf,
  agentMemoryWritable,
  createAgentMemoryEvidenceCheck,
  readAgentMemory,
  readPlanLedger,
  recordAgentMemory,
  resolveAgentMemoryRefs,
  resolveAgentMemoryWait,
} from "@lervo/repository-knowledge-runtime";

import {
  addedCommitment,
  doneCommitment,
  handedCommitment,
  waitingCommitment,
  withdrawnCommitment,
  type CommitmentCaller,
} from "./agent-commitment-entries.js";
import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { lookUpCommandSessionAgent } from "./session-agent.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";
import { teamAgents } from "./workspace-participants.js";

export const agentCommitmentUsage = [
  "  lervo agent commitment add --subject <subject> --closes-on <ref>... [--text <text>] [--anchor <ref>...] [--root <path>] [--json]",
  "  lervo agent commitment done <item> --evidence <ref>... [--root <path>] [--json]",
  "  lervo agent commitment wait <item> (--on <event> --anchor <ref> | --on room_answered --from <agent-id>) [--root <path>] [--json]",
  "  lervo agent commitment hand <item> --to <agent-id> [--root <path>] [--json]",
  "  lervo agent commitment withdraw <item> [--root <path>] [--json]   (only a commitment Lervo captured from a turn that held none)",
  "    <item>: an argument starting memory_ is the commitment's item ID; any other is a subject of the caller's own items. The caller is the session's agent (LERVO_AGENT_ID), never a flag.",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;

class CommitmentUsageError extends Error {}

function parseCommitmentArguments(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      subject: { type: "string" },
      text: { type: "string" },
      "closes-on": { type: "string", multiple: true },
      anchor: { type: "string", multiple: true },
      evidence: { type: "string", multiple: true },
      on: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      // Parsed only to refuse it: the caller is never taken from a flag.
      agent: { type: "string" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}
type CommitmentValues = ReturnType<typeof parseCommitmentArguments>["values"];

/**
 * The caller is the agent the command's provider session runs as, from that session's launch
 * record, and `LERVO_AGENT_ID` must name the same agent (`agent_not_caller`). `--agent` never
 * overrides it, and a session Lervo did not launch for an agent holds no commitments.
 */
async function callerOf(
  values: CommitmentValues,
  environment: NodeJS.ProcessEnv,
): Promise<CommitmentCaller> {
  const refuse = (message: string): never => {
    throw new CommandFailure("agent_not_caller", message);
  };
  if (values.agent !== undefined)
    refuse("A commitment belongs to the session's own agent; --agent is not accepted.");
  // Every provider session the environment names is looked up, so an agent of one provider
  // started inside another provider's session is still found (`lookUpCommandSessionAgent`).
  const lookup = await lookUpCommandSessionAgent(environment);
  if (lookup.status === "unreadable")
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo could not read the hosted launch records, so it cannot tell which agent this session runs as; nothing was recorded.",
    );
  if (lookup.status === "none")
    return refuse(
      "Only an agent's own session holds commitments; this session has no launch record naming an agent.",
    );
  const { agent, session } = lookup;
  if (environment.LERVO_AGENT_ID !== agent.agentId)
    refuse(`This session runs as ${agent.agentId}; LERVO_AGENT_ID names another agent.`);
  return {
    agentId: agent.agentId,
    workspaceId: agent.conversationId,
    sessionDigest: sha256(session.providerSessionId),
  };
}

function parseRefs(values: readonly string[] | undefined): AgentMemoryRef[] {
  return (values ?? []).map((value) => {
    const ref = parseAgentMemoryRef(value);
    if (ref === null) throw new CommitmentUsageError(`"${value}" is not a reference Lervo reads.`);
    return ref;
  });
}

interface CommitmentContext {
  readonly caller: CommitmentCaller;
  readonly values: CommitmentValues;
  readonly item: string | undefined;
  readonly executionRoot: string;
  readonly evidenceRoot: string;
  readonly storage: Awaited<ReturnType<typeof openKnowledgeStoreStorage>>;
  /**
   * `handoff` lets the giver's `decision` end its open commitment once the receiver holds it, and
   * `withdrawal` lets a `decision` end a commitment Lervo captured from a turn.
   */
  readonly record: (
    entry: AgentMemoryEntry,
    options?: { handoff?: { receiverId: string }; withdrawal?: true },
  ) => ReturnType<typeof recordAgentMemory>;
  readonly now: Date;
}

/**
 * The caller's open commitment that `<item>` names: an argument starting `memory_` is an item ID,
 * any other a subject of the caller's own items (ADR-0696). A refusal always names the item ID.
 */
async function heldCommitment(context: CommitmentContext): Promise<AgentMemoryEntry> {
  const item = context.item;
  if (item === undefined) throw new CommitmentUsageError("Name the commitment: <item>.");
  const itemId = item.startsWith("memory_")
    ? item
    : agentMemoryItemId(context.caller.agentId, item);
  const own = (await readAgentMemory(context.storage, context.caller.agentId)).entries;
  const held = own.find((stored) => stored.itemId === itemId)?.entry;
  if (held?.kind !== "commitment")
    throw new CommandFailure(
      "commitment_not_held",
      `${itemId} is not an open commitment of ${context.caller.agentId}.`,
      { itemId },
    );
  return held;
}

async function add(context: CommitmentContext) {
  const { values } = context;
  const subject = values.subject;
  if (subject === undefined) throw new CommitmentUsageError("--subject is required.");
  if ((values["closes-on"] ?? []).length === 0)
    throw new CommitmentUsageError("Name what closes the commitment with --closes-on.");
  const resolveAll = (list: string[] | undefined) =>
    resolveAgentMemoryRefs(context.executionRoot, parseRefs(list));
  const entry = addedCommitment(context.caller, {
    subject,
    text: (values.text ?? subject).trim(),
    closesOn: (await resolveAll(values["closes-on"])).map(agentMemoryAnchorOf),
    anchors: (await resolveAll(values.anchor)).map(agentMemoryAnchorOf),
    now: context.now,
  });
  return [{ entry, recorded: await context.record(entry) }];
}

async function done(context: CommitmentContext) {
  const held = await heldCommitment(context);
  const refs = parseRefs(context.values.evidence);
  if (refs.length === 0) throw new CommitmentUsageError("Name the evidence with --evidence.");
  const evidence = (await resolveAgentMemoryRefs(context.executionRoot, refs)).map(
    agentMemoryEvidenceOf,
  );
  const entry = doneCommitment(context.caller, held, evidence, context.now);
  return [{ entry, recorded: await context.record(entry) }];
}

async function wait(context: CommitmentContext) {
  const held = await heldCommitment(context);
  const on = context.values.on as AgentMemoryWaitEvent | undefined;
  if (on === undefined || !AGENT_MEMORY_WAIT_EVENTS.includes(on))
    throw new CommitmentUsageError(`--on is one of ${AGENT_MEMORY_WAIT_EVENTS.join(", ")}.`);
  const anchors = context.values.anchor ?? [];
  const from = context.values.from;
  // An answer is awaited from an agent in this conversation; every other event on an anchor.
  if (on === "room_answered" && (anchors.length > 0 || from === undefined))
    throw new CommitmentUsageError("room_answered takes --from <agent-id> and no --anchor.");
  if (on !== "room_answered" && (from !== undefined || anchors.length !== 1))
    throw new CommitmentUsageError(
      `${on} takes one --anchor (pr:<ref> or tag:<name>) and no --from.`,
    );
  const target = on === "room_answered" ? from : anchors[0];
  const waitsOn = await resolveAgentMemoryWait(context.executionRoot, `${on}:${target}`, {
    since: context.now.toISOString(),
    conversationId: context.caller.workspaceId,
  });
  const entry = waitingCommitment(context.caller, held, waitsOn, context.now);
  return [{ entry, recorded: await context.record(entry) }];
}

/** The part of a commitment a hand-off carries, to tell a retry from the receiver's own work. */
const carried = (entry: AgentMemoryEntry) =>
  canonicalJson([entry.kind, entry.text, entry.closesOn, entry.waitsOn ?? null]);

async function hand(context: CommitmentContext) {
  const held = await heldCommitment(context);
  const to = context.values.to;
  if (to === undefined || !AGENT_ID.test(to) || to === context.caller.agentId)
    throw new CommitmentUsageError("--to is another agent's ID.");
  const team = await teamAgents(context.evidenceRoot);
  if (!team.some((agent) => agent.agentId === to))
    throw new CommandFailure("commitment_receiver_invalid", `${to} is not an active teammate.`);
  const theirs = (await readAgentMemory(context.storage, to)).entries.find(
    (stored) => stored.entry.subject === held.subject,
  )?.entry;
  const fresh = handedCommitment(context.caller, held, to, context.now);
  // The receiver's own different commitment on this subject is never overwritten.
  if (theirs?.kind === "commitment" && carried(theirs) !== carried(fresh.receiver))
    throw new CommandFailure(
      "commitment_subject_taken",
      `${to} already holds another commitment on ${held.subject}.`,
    );
  // A repeat after a failed second write keeps the receiver's hand-off time for both versions.
  const { receiver, giver } =
    theirs?.kind === "commitment"
      ? handedCommitment(context.caller, held, to, new Date(theirs.recordedAt))
      : fresh;
  // The receiver first: if the giver's write fails, both hold it, and running hand again ends it.
  const first = { entry: receiver, recorded: await context.record(receiver) };
  try {
    return [
      first,
      { entry: giver, recorded: await context.record(giver, { handoff: { receiverId: to } }) },
    ];
  } catch (error) {
    if (!(error instanceof AgentMemoryError) || error.code !== "agent_memory_handoff_unmatched")
      throw error;
    // The receiver changed its commitment between the two writes: the giver's stays open.
    const itemId = agentMemoryItemId(context.caller.agentId, held.subject);
    throw new CommandFailure(
      "agent_memory_handoff_unmatched",
      `${itemId} was not handed to ${to}: ${to} no longer holds it as the same commitment recorded at this hand-off. It stays your open commitment, and your Stop gate checks it as yours.`,
      { itemId },
    );
  }
}

/**
 * `withdraw`: a commitment Lervo captured from a turn that held none, such as a turn whose "I'll
 * look" was an answer, ends as a `decision` that says so. One the agent recorded is refused.
 */
async function withdraw(context: CommitmentContext) {
  const held = await heldCommitment(context);
  const entry = withdrawnCommitment(context.caller, held, context.now);
  try {
    return [{ entry, recorded: await context.record(entry, { withdrawal: true }) }];
  } catch (error) {
    if (!(error instanceof AgentMemoryError) || error.code !== "agent_memory_withdrawal_refused")
      throw error;
    throw new CommandFailure(error.code, error.message, {
      itemId: agentMemoryItemId(context.caller.agentId, held.subject),
    });
  }
}

const actions = { add, done, wait, hand, withdraw } as const;

/**
 * `lervo agent commitment add|done|wait|hand|withdraw` (ADR-0696 part 1): the caller's commitments,
 * recorded at once through ADR-0693's store write, so its `Stop` gate reads them in the same turn.
 * Agent bookkeeping, never asked of the owner.
 */
export async function runAgentCommitmentCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseCommitmentArguments(args);
    const [action, item, ...rest] = positionals;
    if (action === undefined || !Object.hasOwn(actions, action) || rest.length > 0)
      throw new CommitmentUsageError(
        "Specify a commitment action: add, done, wait, hand, or withdraw.",
      );
    if ((action === "add") !== (item === undefined))
      throw new CommitmentUsageError(
        action === "add" ? "add takes no <item>." : `${action} takes one <item>.`,
      );
    const caller = await callerOf(values, environment);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const project = await openProjectStorage(roots.evidenceRoot);
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot).catch(async (error) => {
      await project.close();
      throw error;
    });
    try {
      if (!agentMemoryWritable(storage))
        throw new CommandFailure(
          "agent_memory_unavailable",
          "This repository's store writes below schema 21, so it holds no commitments yet.",
        );
      const checkEvidence = createAgentMemoryEvidenceCheck({
        repositoryRoot: roots.executionRoot,
        readPlanLedger: () => readPlanLedger(project),
      });
      const written = await actions[action as keyof typeof actions]({
        caller,
        values,
        item,
        executionRoot: roots.executionRoot,
        evidenceRoot: roots.evidenceRoot,
        storage,
        record: (entry, options = {}) =>
          recordAgentMemory(storage, { entry, checkEvidence, ...options }),
        now: new Date(),
      });
      io.stdout(
        json
          ? `${JSON.stringify(
              {
                schemaVersion: 1,
                action,
                entries: written.map(({ entry, recorded }) => ({
                  ...recorded,
                  agentId: entry.agentId,
                  subject: entry.subject,
                  kind: entry.kind,
                })),
              },
              null,
              2,
            )}\n`
          : written
              .map(
                ({ entry, recorded }) =>
                  `Recorded ${entry.kind} on ${entry.subject} for ${entry.agentId} as ${recorded.itemId}.\n`,
              )
              .join(""),
      );
      return 0;
    } finally {
      await storage.close();
      await project.close();
    }
  } catch (error) {
    if (error instanceof CommitmentUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${agentCommitmentUsage}\n`);
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
