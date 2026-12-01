import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

import { listAgents } from "@lervo/agent-workforce";
import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_KINDS,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryEvidence,
  type AgentMemoryKind,
  type Anchor,
  type KnowledgeRuleAction,
} from "@lervo/repository-knowledge";
import {
  AgentMemoryError,
  createAgentMemoryEvidenceCheck,
  readPlanLedger,
  recordAgentMemory,
  type AgentMemoryEvidenceCheck,
} from "@lervo/repository-knowledge-runtime";

import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryUsage = [
  "  lervo agent memory record --kind <result|decision|feedback|commitment> --subject <subject> (--text <text> | --stdin) [--evidence <ref>...] [--anchor <ref>...] [--closes-on <ref>...] [--path <glob>...] [--action <edit|commit|push|merge|claim>...] [--agent <agent-id>] [--conversation <wsp-id>] [--session <provider-session-id>] [--root <path>] [--json]",
  "    <ref>: commit:<sha> | pr:[<owner>/<repo>#]<n>[@<sha>] | plan:<pli_…> | tag:<name> | file:<path>",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const ACTIONS: readonly KnowledgeRuleAction[] = ["edit", "commit", "push", "merge", "claim"];
const PULL_REQUEST = /^(?:([\w.-]+\/[\w.-]+)#)?(\d{1,7})(?:@([0-9a-f]{7,40}))?$/iu;

class AgentMemoryUsageError extends Error {}

/** What a ref names, before a file's content hash or a pull request's repository is known. */
type Ref =
  | { kind: "commit"; sha: string }
  | { kind: "pull_request"; repository: string | null; number: number; commit?: string }
  | { kind: "plan_item"; itemId: string }
  | { kind: "tag"; name: string }
  | { kind: "file"; path: string };

function parseRef(value: string): Ref {
  const colon = value.indexOf(":");
  const [prefix, rest] = colon < 0 ? ["", ""] : [value.slice(0, colon), value.slice(colon + 1)];
  switch (prefix) {
    case "commit":
      if (/^[0-9a-f]{7,40}$/iu.test(rest)) return { kind: "commit", sha: rest.toLowerCase() };
      break;
    case "pr": {
      const match = PULL_REQUEST.exec(rest);
      if (match !== null)
        return {
          kind: "pull_request",
          repository: match[1] ?? null,
          number: Number(match[2]),
          ...(match[3] === undefined ? {} : { commit: match[3].toLowerCase() }),
        };
      break;
    }
    case "plan":
      if (/^pli_[0-9a-f]{24}$/u.test(rest)) return { kind: "plan_item", itemId: rest };
      break;
    case "tag":
      if (/^[\w.-]{1,128}$/u.test(rest)) return { kind: "tag", name: rest };
      break;
    case "file":
      if (rest !== "") return { kind: "file", path: rest };
      break;
  }
  throw new AgentMemoryUsageError(`"${value}" is not a reference Lervo reads.`);
}

/** The GitHub repository of the `origin` remote, such as `owner/name`, or null. */
function originRepository(root: string): Promise<string | null> {
  return new Promise((resolveRun) => {
    execFile(
      "git",
      ["remote", "get-url", "origin"],
      { cwd: root, timeout: 10_000 },
      (error, out) => {
        const match =
          error === null
            ? /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(out.trim())
            : null;
        resolveRun(match?.[1] ?? null);
      },
    );
  });
}

/** Turns refs into evidence and anchors: a file's current content hash, a pull request's repository. */
async function resolveRefs(root: string, refs: readonly Ref[]) {
  let origin: string | null | undefined;
  const repository = async () =>
    origin === undefined ? (origin = await originRepository(root)) : origin;
  const resolved: (AgentMemoryEvidence & { commit?: string })[] = [];
  for (const ref of refs) {
    if (ref.kind === "pull_request") {
      const named = ref.repository ?? (await repository());
      if (named === null)
        throw new AgentMemoryUsageError(
          `The origin remote names no GitHub repository; name pr:<owner>/<repo>#${ref.number}.`,
        );
      resolved.push({ ...ref, repository: named });
    } else if (ref.kind === "file") {
      const absolute = resolve(root, ref.path);
      const inside = relative(root, absolute);
      if (isAbsolute(ref.path) || inside.startsWith("..") || isAbsolute(inside))
        throw new AgentMemoryUsageError(`file:${ref.path} is not inside the checkout.`);
      const bytes = await readFile(absolute).catch(() => {
        throw new AgentMemoryUsageError(`file:${ref.path} cannot be read.`);
      });
      const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
      resolved.push({ kind: "file", path: inside.split("\\").join("/"), sha256: digest });
    } else resolved.push(ref);
  }
  return resolved;
}

function evidenceOf(item: AgentMemoryEvidence & { commit?: string }): AgentMemoryEvidence {
  if (item.kind !== "pull_request") return item;
  return { kind: "pull_request", repository: item.repository, number: item.number };
}

function anchorOf(item: AgentMemoryEvidence & { commit?: string }): Anchor {
  switch (item.kind) {
    case "commit":
      throw new AgentMemoryUsageError(
        "A commit is evidence, not an anchor; anchor its pull request or tag.",
      );
    case "pull_request":
      return {
        kind: "pull_request",
        repository: item.repository,
        number: item.number,
        ...(item.commit === undefined ? {} : { commit: item.commit }),
      };
    case "plan_item":
      return item;
    case "tag":
      return { kind: "tag", name: item.name };
    case "file":
      return item;
  }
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
  const resolveAll = (list: string[] | undefined) => resolveRefs(root, (list ?? []).map(parseRef));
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
      evidence: (await resolveAll(values.evidence)).map(evidenceOf),
    },
    anchors: (await resolveAll(values.anchor)).map(anchorOf),
    closesOn: (await resolveAll(values["closes-on"])).map(anchorOf),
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
