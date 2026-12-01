import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { listAgents } from "@lervo/agent-workforce";
import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_KINDS,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryKind,
  type AgentMemoryRef,
  type KnowledgeRuleAction,
} from "@lervo/repository-knowledge";
import {
  AgentMemoryError,
  agentMemoryAnchorOf,
  agentMemoryEvidenceOf,
  createAgentMemoryEvidenceCheck,
  readPlanLedger,
  recordAgentMemory,
  resolveAgentMemoryRefs,
  resolveAgentMemoryWait,
  type AgentMemoryEvidenceCheck,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryUsage = [
  "  lervo agent memory record --kind <result|decision|feedback|commitment> --subject <subject> (--text <text> | --stdin) [--evidence <ref>...] [--anchor <ref>...] [--closes-on <ref>...] [--waits-on <event>:<ref|agent-id>] [--path <glob>...] [--action <edit|commit|push|merge|claim>...] [--agent <agent-id>] [--conversation <wsp-id>] [--session <provider-session-id>] [--root <path>] [--json]",
  "    <ref>: commit:<sha> | pr:[<owner>/<repo>#]<n>[@<sha>] | plan:<pli_…> | tag:<name> | file:<path>",
  "    --waits-on: ci_completed, review_commented, pr_merged, or pr_closed with pr:<ref>; tag_published with tag:<name>; room_answered with an agent ID",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const ACTIONS: readonly KnowledgeRuleAction[] = ["edit", "commit", "push", "merge", "claim"];

class AgentMemoryUsageError extends Error {}

function parseRefs(values: readonly string[] | undefined): AgentMemoryRef[] {
  return (values ?? []).map((value) => {
    const ref = parseAgentMemoryRef(value);
    if (ref === null) throw new AgentMemoryUsageError(`"${value}" is not a reference Lervo reads.`);
    return ref;
  });
}

function parseRecordArguments(args: string[]) {
  return parseArgs({
    args,
    strict: true,
    allowPositionals: true,
    options: {
      kind: { type: "string" },
      subject: { type: "string" },
      text: { type: "string" },
      stdin: { type: "boolean" },
      evidence: { type: "string", multiple: true },
      anchor: { type: "string", multiple: true },
      "closes-on": { type: "string", multiple: true },
      "waits-on": { type: "string" },
      path: { type: "string", multiple: true },
      action: { type: "string", multiple: true },
      agent: { type: "string" },
      conversation: { type: "string" },
      session: { type: "string" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}

async function readText(values: ReturnType<typeof parseRecordArguments>["values"], io: CliIo) {
  if ((values.text === undefined) === (values.stdin !== true))
    throw new AgentMemoryUsageError("Give the entry's text with exactly one of --text or --stdin.");
  if (values.text !== undefined) return values.text.trim();
  if (io.stdin === undefined) throw new AgentMemoryUsageError("This command has no stdin.");
  return (await io.stdin(16 * 1024)).trim();
}

/**
 * The agent recording: only an agent, as itself, from its own session. `--agent` may only repeat
 * the session's own agent (`agent_not_caller`), the owner's terminal records nothing (owner
 * feedback reaches an agent through intake, ADR-0693 decision 2), and the agent must be
 * registered in the project.
 */
async function callerAgent(
  named: string | undefined,
  root: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const caller = environment.LERVO_AGENT_ID;
  if (caller === undefined || !AGENT_ID.test(caller))
    throw new CommandFailure(
      "agent_not_caller",
      "Only an agent records its memory, as itself, from its own session; the owner's terminal records none.",
    );
  if (named !== undefined && named !== caller)
    throw new CommandFailure("agent_not_caller", "An agent records only its own memory.");
  const registered = await listAgents(root, { readOnly: true }).then(
    (agents) => agents.some((agent) => agent.agentId === caller),
    () => false,
  );
  if (!registered)
    throw new CommandFailure(
      "agent_not_registered",
      `Agent ${caller} is not registered in this project.`,
    );
  return caller;
}

/** The entry the arguments describe, its evidence resolved against the checkout. */
async function entryOf(
  values: ReturnType<typeof parseRecordArguments>["values"],
  io: CliIo,
  root: string,
  environment: NodeJS.ProcessEnv,
  agentId: string,
): Promise<AgentMemoryEntry> {
  const kind = values.kind as AgentMemoryKind | undefined;
  if (kind === undefined || !AGENT_MEMORY_KINDS.includes(kind))
    throw new AgentMemoryUsageError(`--kind is one of ${AGENT_MEMORY_KINDS.join(", ")}.`);
  if (values.subject === undefined) throw new AgentMemoryUsageError("--subject is required.");
  const actions = (values.action ?? []) as KnowledgeRuleAction[];
  if (actions.some((action) => !ACTIONS.includes(action)))
    throw new AgentMemoryUsageError(`--action is one of ${ACTIONS.join(", ")}.`);
  const sessionId = values.session ?? environment.CLAUDE_CODE_SESSION_ID;
  const resolveAll = (list: string[] | undefined) => resolveAgentMemoryRefs(root, parseRefs(list));
  return {
    schemaVersion: 1,
    agentId,
    workspaceId: values.conversation ?? environment.LERVO_CONVERSATION_ID ?? null,
    subject: values.subject,
    kind,
    text: await readText(values, io),
    scope: { paths: [...new Set(values.path ?? [])], actions: [...new Set(actions)] },
    source: {
      origin: "agent_record",
      sessionDigest: sessionId === undefined || sessionId === "" ? null : sha256(sessionId),
      workDigest: null,
      evidence: (await resolveAll(values.evidence)).map(agentMemoryEvidenceOf),
    },
    anchors: (await resolveAll(values.anchor)).map(agentMemoryAnchorOf),
    closesOn: (await resolveAll(values["closes-on"])).map(agentMemoryAnchorOf),
    waitsOn:
      values["waits-on"] === undefined
        ? null
        : await resolveAgentMemoryWait(root, values["waits-on"], {
            since: new Date().toISOString(),
            conversationId: values.conversation ?? environment.LERVO_CONVERSATION_ID ?? null,
          }),
    level: "agent",
    recordedAt: new Date().toISOString(),
  };
}

/**
 * `lervo agent memory record`: an agent records a result, a decision, a correction it received,
 * or a commitment (ADR-0693). Agent bookkeeping, never asked of the owner. The same agent and
 * subject is one entry, so recording again merges into it. Evidence is checked before anything is
 * written; a result needs evidence that shows it.
 */
export async function runAgentMemoryCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
  checkEvidence?: (
    root: string,
    readLedger: () => ReturnType<typeof readPlanLedger>,
  ) => AgentMemoryEvidenceCheck,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseRecordArguments(args);
    if (positionals.length !== 1 || positionals[0] !== "record")
      throw new AgentMemoryUsageError("Specify a memory action: record.");
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const agentId = await callerAgent(values.agent, roots.evidenceRoot, environment);
    const entry = await entryOf(values, io, roots.executionRoot, environment, agentId);
    const project = await openProjectStorage(roots.evidenceRoot);
    try {
      const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
      try {
        const readLedger = () => readPlanLedger(project);
        const recorded = await recordAgentMemory(storage, {
          entry,
          checkEvidence:
            checkEvidence?.(roots.executionRoot, readLedger) ??
            createAgentMemoryEvidenceCheck({
              repositoryRoot: roots.executionRoot,
              readPlanLedger: readLedger,
            }),
        });
        io.stdout(
          json
            ? `${JSON.stringify({ schemaVersion: 1, ...recorded, subject: entry.subject, kind: entry.kind }, null, 2)}\n`
            : recorded.outcome === "unchanged"
              ? `Memory on ${entry.subject} is already this entry (${recorded.itemId}).\n`
              : `Recorded ${entry.kind} on ${entry.subject} as ${recorded.itemId} (store version ${recorded.version}).\n`,
        );
        return 0;
      } finally {
        await storage.close();
      }
    } finally {
      await project.close();
    }
  } catch (error) {
    if (error instanceof AgentMemoryUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${agentMemoryUsage}\n`);
      return 1;
    }
    if (error instanceof AgentMemoryError || error instanceof CommandFailure) {
      io.stderr(
        json
          ? `${JSON.stringify({ code: error.code, message: error.message })}\n`
          : `${error.code}: ${error.message}\n`,
      );
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
