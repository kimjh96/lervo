import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_KINDS,
  agentMemoryEntryItemId,
  KNOWLEDGE_RULE_ACTIONS,
  parseAgentMemoryRef,
  sha256,
  type AgentMemoryEntry,
  type AgentMemoryRef,
  type KnowledgeRuleAction,
} from "@lervo/repository-knowledge";
import {
  AgentMemoryError,
  agentMemoryAnchorOf,
  agentMemoryCloseOf,
  agentMemoryEvidenceOf,
  createAgentMemoryEvidenceCheck,
  findSupersededMemory,
  readKnowledgeStore,
  readPlanLedger,
  recordAgentMemory,
  supersedeAgentMemory,
  resolveAgentMemoryRefs,
  resolveAgentMemoryWait,
  type AgentMemoryEvidenceCheck,
  type AgentMemoryRecordResult,
  type AgentMemorySupersedeOutcome,
} from "@lervo/repository-knowledge-runtime";

import { callerAgent } from "./agent-memory-caller.js";
import { markMemoryShown, readSeenMemory, unmergedLines, writeBase } from "./agent-memory-seen.js";
import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { lessonPathForm } from "./lesson-path-form.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryUsage = [
  "  lervo agent memory record --kind <result|decision|feedback|commitment> --subject <subject> (--text <text> | --stdin) [--evidence <ref>...] [--anchor <ref>...] [--closes-on <ref>...] [--waits-on room_answered:<agent-id>] [--path <glob>...] [--action <edit|commit|push|merge|claim|pull_request|review|release|assign>...] [--supersedes <memory-id>] [--agent <agent-id>] [--conversation <wsp-id>] [--session <provider-session-id>] [--root <path>] [--json]",
  "    <ref>: commit:<sha> | pr:[<owner>/<repo>#]<n>[@<sha>] | plan:<pli_…> | tag:<name> | file:<path>",
  "    --waits-on: the teammate whose answer the commitment waits on",
  "    --supersedes: your entry on another subject that this one reverses; it stops being delivered",
].join("\n");

const ACTIONS: readonly KnowledgeRuleAction[] = KNOWLEDGE_RULE_ACTIONS;

class AgentMemoryUsageError extends CommandUsageError {}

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
      supersedes: { type: "string" },
      root: { type: "string" },
      json: { type: "boolean" },
    },
  });
}

type RecordValues = ReturnType<typeof parseRecordArguments>["values"];

async function readText(values: RecordValues, io: CliIo) {
  if (values.text !== undefined) return values.text.trim();
  if (io.stdin === undefined) throw new AgentMemoryUsageError("This command has no stdin.");
  return (await io.stdin(16 * 1024)).trim();
}

/** The paths in the form delivery matches; one no delivery could match is refused. */
async function entryPaths(root: string, given: readonly string[]): Promise<string[]> {
  const forms = await Promise.all(given.map((path) => lessonPathForm(root, path)));
  return [
    ...new Set(
      forms.map((form, at) => {
        if ("path" in form) return form.path;
        const what = form.not === "outside" ? "is outside this repository" : "is all of it";
        throw new AgentMemoryUsageError(
          `--path ${given[at]!} ${what}, where no entry is delivered. Give a file, folder, or glob inside the repository.`,
        );
      }),
    ),
  ];
}

/** What the line itself says of the entry, read before the store or the caller (ADR-1032). */
function entryArguments(values: RecordValues) {
  const kind = AGENT_MEMORY_KINDS.find((known) => known === values.kind);
  if (kind === undefined)
    throw new AgentMemoryUsageError(`--kind is one of ${AGENT_MEMORY_KINDS.join(", ")}.`);
  if (values.subject === undefined) throw new AgentMemoryUsageError("--subject is required.");
  const actions = (values.action ?? []) as KnowledgeRuleAction[];
  if (actions.some((action) => !ACTIONS.includes(action)))
    throw new AgentMemoryUsageError(`--action is one of ${ACTIONS.join(", ")}.`);
  if ((values.text === undefined) === (values.stdin !== true))
    throw new AgentMemoryUsageError("Give the entry's text with exactly one of --text or --stdin.");
  return {
    kind,
    subject: values.subject,
    actions,
    evidence: parseRefs(values.evidence),
    anchors: parseRefs(values.anchor),
    closesOn: parseRefs(values["closes-on"]),
  };
}

/** The entry the arguments describe, its evidence resolved against the checkout. */
async function entryOf(
  values: RecordValues,
  named: ReturnType<typeof entryArguments>,
  io: CliIo,
  root: string,
  caller: Awaited<ReturnType<typeof callerAgent>>,
): Promise<AgentMemoryEntry> {
  // The session and conversation the caller's launch record names, unless the agent names others.
  const sessionId = values.session ?? caller.session.providerSessionId;
  const resolveAll = (refs: AgentMemoryRef[]) => resolveAgentMemoryRefs(root, refs);
  return {
    schemaVersion: 1,
    agentId: caller.agent.agentId,
    workspaceId: values.conversation ?? caller.agent.conversationId,
    subject: named.subject,
    kind: named.kind,
    text: await readText(values, io),
    scope: {
      paths: await entryPaths(root, values.path ?? []),
      actions: [...new Set(named.actions)],
    },
    source: {
      origin: "agent_record",
      sessionDigest: sessionId === undefined || sessionId === "" ? null : sha256(sessionId),
      workDigest: null,
      evidence: (await resolveAll(named.evidence)).map(agentMemoryEvidenceOf),
    },
    anchors: (await resolveAll(named.anchors)).map(agentMemoryAnchorOf),
    closesOn: (await resolveAll(named.closesOn)).map(agentMemoryCloseOf),
    // The agent names the subject here; kept only when this record creates the item (#1381).
    subjectFrom: "agent",
    waitsOn:
      values["waits-on"] === undefined
        ? null
        : resolveAgentMemoryWait(values["waits-on"], {
            since: new Date().toISOString(),
            conversationId: values.conversation ?? caller.agent.conversationId,
          }),
    level: "agent",
    recordedAt: new Date().toISOString(),
  };
}

function recordedLines(entry: AgentMemoryEntry, recorded: AgentMemoryRecordResult): string {
  const line =
    recorded.outcome === "unchanged"
      ? `Memory on ${entry.subject} is already this entry (${recorded.itemId}).`
      : `Recorded ${entry.kind} on ${entry.subject} as ${recorded.itemId} (store version ${recorded.version}).`;
  return `${[line, ...unmergedLines({ subject: entry.subject, kind: entry.kind, text: entry.text, unmerged: recorded.unmerged })].join("\n")}\n`;
}

function supersededLine(supersedes: {
  itemId: string;
  outcome: AgentMemorySupersedeOutcome;
}): string {
  switch (supersedes.outcome) {
    case "superseded":
      return `${supersedes.itemId} now rests, superseded by this entry; it is no longer delivered.`;
    case "already_resting":
      return `${supersedes.itemId} was already put to rest meanwhile; it stays as it is.`;
    case "not_superseded":
      return `${supersedes.itemId} kept changing and was not put to rest; this entry is recorded. Run \`lervo agent memory record\` with --supersedes ${supersedes.itemId} again.`;
  }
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
    const named = entryArguments(values);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const caller = await callerAgent(values.agent, roots.evidenceRoot, environment);
    const entry = await entryOf(values, named, io, roots.executionRoot, caller);
    const project = await openProjectStorage(roots.evidenceRoot);
    try {
      const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
      try {
        const readLedger = () => readPlanLedger(project);
        const itemId = agentMemoryEntryItemId(entry);
        // The base is the version this session saw; a text it did not see is kept beside (ADR-0726).
        const seen = await readSeenMemory(roots.evidenceRoot, caller.session);
        const current = readKnowledgeStore(storage).items.get(itemId)?.contentHash ?? null;
        // The entry this one reverses, checked before anything is written (ADR-0726 decision 4).
        const superseded =
          values.supersedes === undefined
            ? null
            : await findSupersededMemory(storage, {
                agentId: caller.agent.agentId,
                itemId: values.supersedes,
                subject: entry.subject,
              });
        const recorded = await recordAgentMemory(storage, {
          entry,
          checkEvidence:
            checkEvidence?.(roots.executionRoot, readLedger) ??
            createAgentMemoryEvidenceCheck({
              repositoryRoot: roots.executionRoot,
              readPlanLedger: readLedger,
            }),
          expectedContentHash: writeBase(seen, itemId, current),
          ifBaseMoved: "keep_both",
        });
        // Unmarked, the session's next write on the subject keeps both texts: nothing is lost.
        await markMemoryShown(
          roots.evidenceRoot,
          caller.session,
          recorded.itemId,
          recorded.contentHash,
          new Date(),
        ).catch(() => undefined);
        // The new entry is recorded whatever happens to the one it reverses, and says so.
        const supersedes =
          superseded === null
            ? null
            : {
                itemId: superseded.itemId,
                outcome: await supersedeAgentMemory(
                  storage,
                  superseded,
                  recorded.itemId,
                  new Date(),
                ).catch((error: unknown) =>
                  error instanceof AgentMemoryError
                    ? ("not_superseded" as const)
                    : Promise.reject(error),
                ),
              };
        io.stdout(
          json
            ? `${JSON.stringify({ schemaVersion: 1, ...recorded, subject: entry.subject, kind: entry.kind, ...(supersedes === null ? {} : { supersedes }) }, null, 2)}\n`
            : `${recordedLines(entry, recorded)}${supersedes === null ? "" : `${supersededLine(supersedes)}\n`}`,
        );
        return 0;
      } finally {
        await storage.close();
      }
    } finally {
      await project.close();
    }
  } catch (error) {
    if (json && (error instanceof AgentMemoryError || error instanceof CommandFailure))
      io.stderr(`${JSON.stringify({ code: error.code, message: error.message })}\n`);
    else writeCommandError(io, error, { json, usage: agentMemoryUsage });
    return 1;
  }
}
