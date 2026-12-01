import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type AgentMemoryEntry } from "@lervo/repository-knowledge";
import {
  agentMemoryWritable,
  measureAgentMemoryUse,
  readAgentMemory,
  readKnowledgeStore,
  recallAgentMemory,
  recordKnowledgeDelivery,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryReadUsage = [
  "  lervo agent memory show [<subject>] [--agent <agent-id>] [--root <path>] [--json]",
  "  lervo agent memory usage [--root <path>] [--json]",
  "  lervo agent memory recall <query> [--conversation <wsp-id>] [--agent <agent-id>] [--session <provider-session-id>] [--root <path>] [--json]",
].join("\n");

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
const RECALL_LIMIT = 5;
const NON_CANONICAL = "Non-canonical: your own earlier memory, not a rule or a decision record.";

class AgentMemoryReadUsageError extends Error {}

function source(entry: AgentMemoryEntry): string {
  const conversation = entry.workspaceId ?? "no conversation";
  const turn =
    entry.source.workDigest === null ? "" : `, turn ${entry.source.workDigest.slice(7, 19)}`;
  return `${entry.source.origin} in ${conversation}${turn}, ${entry.recordedAt}`;
}

/** Canon wins over memory: a held entry is named so wherever it is read. */
function heldBy(entry: AgentMemoryEntry): string | null {
  const ruleIds = entry.heldAgainstCanon?.ruleIds ?? null;
  return ruleIds === null ? null : ruleIds.join(", ");
}

/** A dormant entry says why wherever it is read (ADR-0693 decision 5). */
function dormantNote(entry: AgentMemoryEntry): string {
  const dormant = entry.dormant ?? null;
  if (dormant === null) return "";
  return dormant.reason === "reverted"
    ? ` (dormant: revert ${dormant.revertCommit.slice(0, 12)} undid it)`
    : ` (dormant: ${dormant.reason})`;
}

function detail(entry: AgentMemoryEntry, label: string): string {
  const held = heldBy(entry);
  return [
    held === null
      ? `${label} ${entry.kind} ${entry.subject}${dormantNote(entry)}`
      : `Held ${entry.kind} ${entry.subject} (owner rule ${held} decides differently; supersede it)`,
    entry.text,
    `Source: ${source(entry)}.`,
  ].join("\n");
}

function share(count: { loaded: number; used: number; usedShare: number | null; shown: number }) {
  const used = count.usedShare === null ? "unknown" : `${Math.round(count.usedShare * 100)}%`;
  return `shown in ${count.shown} sessions, text loaded ${count.loaded}, used ${count.used} (${used})`;
}

/** `usage`: how every agent's memory is shown, loaded, and used, per agent and per subject. */
async function usage(io: CliIo, root: string | undefined, json: boolean): Promise<number> {
  const roots = await resolveCommandRoots(resolve(io.cwd, root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const measured = await measureAgentMemoryUse(storage);
    if (json) io.stdout(`${JSON.stringify({ schemaVersion: 1, ...measured }, null, 2)}\n`);
    else if (Object.keys(measured.byAgent).length === 0)
      io.stdout("No memory was delivered yet.\n");
    else
      io.stdout(
        `${[
          ...Object.entries(measured.byAgent).map(([agent, count]) => `${agent}: ${share(count)}`),
          ...Object.entries(measured.bySubject).map(([key, count]) => `  ${key}: ${share(count)}`),
        ].join("\n")}\n`,
      );
    return 0;
  } finally {
    await storage.close();
  }
}

/**
 * `lervo agent memory show` and `recall`: the asking agent's own entries. `show` lists subject
 * lines, or one subject's text; `recall` searches every version the agent wrote, replaced ones
 * included, and records what it returned as a `recall` delivery.
 */
export async function runAgentMemoryReadCommand(
  args: string[],
  io: CliIo,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const { values, positionals } = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        agent: { type: "string" },
        conversation: { type: "string" },
        session: { type: "string" },
        root: { type: "string" },
        json: { type: "boolean" },
      },
    });
    const [action, ...rest] = positionals;
    if (action === "usage" && rest.length === 0) return await usage(io, values.root, json);
    const agentId = values.agent ?? environment.LERVO_AGENT_ID;
    if (agentId === undefined || !AGENT_ID.test(agentId))
      throw new AgentMemoryReadUsageError(
        "Memory belongs to an agent; pass --agent or run it from the agent's session.",
      );
    if (values.conversation !== undefined && !WORKSPACE_ID.test(values.conversation))
      throw new AgentMemoryReadUsageError("--conversation is a Lervo conversation ID.");
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    try {
      if (action === "show" && rest.length <= 1) {
        const entries = (await readAgentMemory(storage, agentId)).entries;
        const chosen =
          rest[0] === undefined ? entries : entries.filter((s) => s.entry.subject === rest[0]);
        if (json)
          io.stdout(
            `${JSON.stringify({ schemaVersion: 1, nonCanonical: true, entries: chosen }, null, 2)}\n`,
          );
        else if (chosen.length === 0) io.stdout("No memory entries.\n");
        else if (rest[0] === undefined)
          io.stdout(
            `${NON_CANONICAL}\n${chosen.map((s) => `- ${s.entry.kind} ${s.entry.subject}${heldBy(s.entry) === null ? "" : " (held)"}${dormantNote(s.entry)}`).join("\n")}\n`,
          );
        else io.stdout(`${NON_CANONICAL}\n${detail(chosen[0]!.entry, "Current")}\n`);
        return 0;
      }
      if (action === "recall" && rest.length > 0) {
        const found = await recallAgentMemory(storage, {
          agentId,
          query: rest.join(" "),
          conversationId: values.conversation ?? null,
          limit: RECALL_LIMIT,
        });
        const sessionId = values.session ?? environment.CLAUDE_CODE_SESSION_ID;
        // A held entry's text reaches no session as memory, so it is recorded omitted.
        const loadable = found.filter((item) => heldBy(item.entry) === null);
        if (found.length > 0 && sessionId !== undefined && agentMemoryWritable(storage))
          recordKnowledgeDelivery(storage, {
            sessionDigest: sha256(sessionId),
            agentId,
            adapter: "cli",
            turnDigest: sha256(`${sessionId}\0recall:${rest.join(" ")}`),
            version: readKnowledgeStore(storage).version,
            trigger: "recall",
            decision: "context",
            selectedRuleIds: [],
            loadedRuleIds: [],
            omittedRules: [],
            outputCharacters: loadable.reduce((sum, item) => sum + item.entry.text.length, 0),
            memory: {
              selectedMemoryIds: found.map((item) => item.itemId),
              loadedMemory: loadable.map((item) => ({
                itemId: item.itemId,
                form: "text",
                anchors: "unknown",
              })),
              omittedMemory: found
                .filter((item) => heldBy(item.entry) !== null)
                .map((item) => ({ itemId: item.itemId, reason: "against_canon" as const })),
            },
          });
        io.stdout(
          json
            ? `${JSON.stringify({ schemaVersion: 1, nonCanonical: true, results: found }, null, 2)}\n`
            : found.length === 0
              ? "No memory matches.\n"
              : `${NON_CANONICAL}\n\n${found.map((item) => (heldBy(item.entry) === null ? detail(item.entry, item.current ? "Current" : "Replaced") : `Held ${item.entry.kind} ${item.entry.subject} (owner rule ${heldBy(item.entry)} decides differently; its text is withheld)`)).join("\n\n")}\n`,
        );
        return 0;
      }
      throw new AgentMemoryReadUsageError("Specify show [<subject>], recall <query>, or usage.");
    } finally {
      await storage.close();
    }
  } catch (error) {
    if (error instanceof AgentMemoryReadUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${agentMemoryReadUsage}\n`);
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
