import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryDormancyText,
  agentMemoryOutdatedNote,
  agentMemoryWrittenAt,
  sha256,
  type AgentMemoryEntry,
} from "@lervo/repository-knowledge";
import {
  agentMemoryCanonUnchecked,
  agentMemoryWritable,
  measureAgentMemoryUse,
  readAgentMemory,
  readAgentMemoryItems,
  readKnowledgeRuleSetDigest,
  readKnowledgeStoreHead,
  recallAgentMemory,
  recordKnowledgeDelivery,
  type AgentMemoryRecall,
  type StoredAgentMemory,
} from "@lervo/repository-knowledge-runtime";

import { callerAgent } from "./agent-memory-caller.js";
import { CommandUsageError, errorCode, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryReadUsage = [
  "  lervo agent memory show [<subject>] [--agent <agent-id>] [--root <path>] [--json]",
  "  lervo agent memory usage [--root <path>] [--json]",
  "  lervo agent memory recall <query> [--conversation <wsp-id>] [--agent <agent-id>] [--session <provider-session-id>] [--root <path>] [--json]",
].join("\n");

const WORKSPACE_ID = /^wsp_[a-f0-9]{24}$/u;
const RECALL_LIMIT = 5;
const NON_CANONICAL = "Non-canonical: your own earlier memory, not a rule or a decision record.";

/** The read gave its text, and its delivery could not be written. */
const READ_UNRECORDED = {
  code: "agent_memory_read_unrecorded",
  text: (cause: string) =>
    `Lervo could not record this read (${cause}), so the check against the owner rules may not ask about it. Read it again to record it.`,
} as const;

/** The recall may have answered from less than the agent's whole memory. */
const RECALL_INCOMPLETE = {
  code: "agent_memory_recall_incomplete",
  text: ({ unreadable, unowned, unsearched }: Omit<AgentMemoryRecall, "results">) =>
    `Lervo could not search every text: ${unreadable} of this agent's could not be read, ${unowned} more could not be read and may be another agent's, and ${unsearched} others are past the limit of one recall or came while it ran.`,
} as const;

class AgentMemoryReadUsageError extends CommandUsageError {}

function source(entry: AgentMemoryEntry): string {
  const conversation = entry.workspaceId ?? "no conversation";
  const turn =
    entry.source.workDigest === null ? "" : `, turn ${entry.source.workDigest.slice(7, 19)}`;
  return `${entry.source.origin} in ${conversation}${turn}, ${agentMemoryWrittenAt(entry)}`;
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
  return ` (dormant: ${agentMemoryDormancyText(dormant)})`;
}

function detail(entry: AgentMemoryEntry, label: string, unchecked = ""): string {
  const held = heldBy(entry);
  return [
    held === null
      ? `${label} ${entry.kind} ${entry.subject}${dormantNote(entry)}${agentMemoryOutdatedNote(entry)}${unchecked}`
      : `Held ${entry.kind} ${entry.subject} (owner rule ${held} decides differently; supersede it)`,
    entry.text,
    `Source: ${source(entry)}.`,
  ].join("\n");
}

/**
 * What the read commands know of the `current` entries they were asked for: which items canon holds
 * back, so no version of them is given as memory, and which no check against the owner rules
 * settled.
 */
async function canonView(
  storage: Parameters<typeof readAgentMemory>[0],
  root: string,
  current: readonly StoredAgentMemory[],
) {
  const held = new Set(
    current.filter((stored) => heldBy(stored.entry) !== null).map((stored) => stored.itemId),
  );
  // The text each item now gives unheld: a hold on an older version of that text no longer stands.
  const unheldText = new Map(
    current
      .filter((stored) => heldBy(stored.entry) === null)
      .map((stored) => [stored.itemId, stored.entry.text]),
  );
  const ruleSetDigest = await Promise.resolve()
    .then(() => readKnowledgeRuleSetDigest(storage, root, readKnowledgeStoreHead(storage)))
    .catch(() => null);
  const unchecked =
    ruleSetDigest === null ? null : await agentMemoryCanonUnchecked(root, current, ruleSetDigest);
  const note = (stored: { itemId: string; entry: AgentMemoryEntry }): string => {
    const why = unchecked === null ? "rules_unreadable" : unchecked.get(stored.itemId);
    return why === undefined ? "" : ` (unchecked against owner rules: ${why})`;
  };
  // Machine output carries no held text either.
  const redact = <T extends { itemId: string; entry: AgentMemoryEntry }>(item: T) =>
    held.has(item.itemId)
      ? { ...item, entry: { ...item.entry, text: null }, withheld: "against_canon" }
      : item;
  return { held, unheldText, note, redact };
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

interface ReadItem {
  itemId: string;
  entry: AgentMemoryEntry;
}

interface ReadRecord {
  sessionId: string;
  agentId: string;
  /** The command and what it asked for, which tells one read from another. */
  asked: string;
  read: readonly ReadItem[];
  withheld: (item: ReadItem) => boolean;
}

/**
 * Records what an agent read by asking for it, as a `recall` delivery: the check against canon asks
 * about an entry once its text reaches an agent (ADR-1079), whichever command brought it. An entry
 * canon holds, and a dormant one, count as omitted, also where the command shows them marked so.
 *
 * Call it once the answer is written. A record that fails, as while another process holds the
 * store's write lock, is told on stderr and leaves the answer and its exit code as they are.
 */
function recordRead(
  io: Pick<CliIo, "stderr">,
  storage: Parameters<typeof recordKnowledgeDelivery>[0],
  read: ReadRecord,
): void {
  try {
    writeRead(storage, read);
  } catch (error) {
    io.stderr(`${READ_UNRECORDED.code}: ${READ_UNRECORDED.text(errorCode(error))}\n`);
  }
}

function writeRead(
  storage: Parameters<typeof recordKnowledgeDelivery>[0],
  { sessionId, agentId, asked, read, withheld }: ReadRecord,
): void {
  if (read.length === 0 || !agentMemoryWritable(storage)) return;
  const dormant = (item: ReadItem) => (item.entry.dormant ?? null) !== null;
  const loadable = read.filter((item) => !withheld(item) && !dormant(item));
  recordKnowledgeDelivery(storage, {
    sessionDigest: sha256(sessionId),
    agentId,
    adapter: "cli",
    turnDigest: sha256(`${sessionId}\0${asked}`),
    version: readKnowledgeStoreHead(storage).version,
    trigger: "recall",
    decision: "context",
    selectedRuleIds: [],
    loadedRuleIds: [],
    omittedRules: [],
    outputCharacters: loadable.reduce((sum, item) => sum + item.entry.text.length, 0),
    memory: {
      selectedMemoryIds: read.map((item) => item.itemId),
      loadedMemory: loadable.map((item) => ({
        itemId: item.itemId,
        form: "text",
        anchors: "unknown",
      })),
      omittedMemory: read
        .filter((item) => withheld(item) || dormant(item))
        .map((item) => ({
          itemId: item.itemId,
          reason: withheld(item) ? ("against_canon" as const) : ("not_applicable" as const),
        })),
    },
  });
}

/**
 * `lervo agent memory show` and `recall`: the asking agent's own entries, from its own session,
 * refused like `record` for anyone else. `show` lists subject lines, or one subject's text;
 * `recall` searches every version the agent wrote, replaced ones included. A read of texts by
 * subject or by query is recorded as a `recall` delivery; the list of subjects is not.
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
    if (!(action === "show" && rest.length <= 1) && !(action === "recall" && rest.length > 0))
      throw new AgentMemoryReadUsageError("Specify show [<subject>], recall <query>, or usage.");
    if (values.conversation !== undefined && !WORKSPACE_ID.test(values.conversation))
      throw new AgentMemoryReadUsageError("--conversation is a Lervo conversation ID.");
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    // Only the asking agent reads its memory (ADR-0693); `--agent` may only repeat it.
    const caller = await callerAgent(values.agent, roots.evidenceRoot, environment);
    const agentId = caller.agent.agentId;
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    // The session the caller's launch record names, unless the agent names another.
    const sessionId = values.session ?? caller.session.providerSessionId;
    try {
      if (action === "show") {
        const chosen = (await readAgentMemory(storage, agentId, rest[0])).entries;
        const canon = await canonView(storage, roots.evidenceRoot, chosen);
        if (json)
          io.stdout(
            `${JSON.stringify({ schemaVersion: 1, nonCanonical: true, entries: chosen.map(canon.redact) }, null, 2)}\n`,
          );
        else if (chosen.length === 0) io.stdout("No memory entries.\n");
        else if (rest[0] === undefined)
          io.stdout(
            `${NON_CANONICAL}\n${chosen.map((s) => `- ${s.entry.kind} ${s.entry.subject}${heldBy(s.entry) === null ? canon.note(s) : " (held)"}${dormantNote(s.entry)}`).join("\n")}\n`,
          );
        else
          io.stdout(
            `${NON_CANONICAL}\n${detail(chosen[0]!.entry, "Current", canon.note(chosen[0]!))}\n`,
          );
        if (rest[0] !== undefined)
          recordRead(io, storage, {
            sessionId,
            agentId,
            asked: `show:${rest[0]}`,
            read: json ? chosen : chosen.slice(0, 1),
            withheld: (item) => heldBy(item.entry) !== null,
          });
        return 0;
      }
      const recall = await recallAgentMemory(storage, {
        agentId,
        query: rest.join(" "),
        conversationId: values.conversation ?? null,
        limit: RECALL_LIMIT,
      });
      const found = recall.results;
      const canon = await canonView(
        storage,
        roots.evidenceRoot,
        await readAgentMemoryItems(
          storage,
          agentId,
          found.map(({ itemId }) => itemId),
        ),
      );
      // No version of an item canon holds back reaches a session as memory: the one before the
      // hold has the same text. Each is recorded omitted.
      // Any version that carries a hold, and any other version of that item with the same text,
      // is withheld too: an older held version outlives a newer text. A text the item's current
      // version gives unheld, after a release or a consistent check, is not withheld: delivery
      // gives it too, and withholding it would record a false omission.
      const heldTexts = new Set(
        found
          .filter((item) => heldBy(item.entry) !== null)
          .map((item) => `${item.itemId}\0${item.entry.text}`),
      );
      const withheld = (item: { itemId: string; entry: AgentMemoryEntry }) =>
        canon.held.has(item.itemId) ||
        ((heldBy(item.entry) !== null || heldTexts.has(`${item.itemId}\0${item.entry.text}`)) &&
          canon.unheldText.get(item.itemId) !== item.entry.text);
      io.stdout(
        json
          ? `${JSON.stringify({ schemaVersion: 1, nonCanonical: true, results: found.map((item) => (withheld(item) ? { ...item, entry: { ...item.entry, text: null }, withheld: "against_canon" } : item)) }, null, 2)}\n`
          : found.length === 0
            ? "No memory matches.\n"
            : `${NON_CANONICAL}\n\n${found.map((item) => (!withheld(item) ? detail(item.entry, item.current ? "Current" : "Replaced", item.current ? canon.note(item) : "") : `Held ${item.entry.kind} ${item.entry.subject} (an owner rule decides differently; its text is withheld)`)).join("\n\n")}\n`,
      );
      if (recall.unreadable > 0 || recall.unowned > 0 || recall.unsearched > 0)
        io.stderr(`${RECALL_INCOMPLETE.code}: ${RECALL_INCOMPLETE.text(recall)}\n`);
      recordRead(io, storage, {
        sessionId,
        agentId,
        asked: `recall:${rest.join(" ")}`,
        read: found,
        withheld,
      });
      return 0;
    } finally {
      await storage.close();
    }
  } catch (error) {
    writeCommandError(io, error, { json, usage: agentMemoryReadUsage });
    return 1;
  }
}
