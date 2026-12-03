import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import type { AgentMemoryEntry } from "@lervo/repository-knowledge";
import {
  enqueueInstructionCapture,
  findOwnerTurnByDigest,
  readAgentMemory,
  recordAgentMemory,
  requestKnowledgeResidentCycle,
  type OwnerTurn,
} from "@lervo/repository-knowledge-runtime";

import { noticeOwnerAct, requireOwnerTerminal } from "./agent-memory-caller.js";
import { CommandFailure, writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryPromoteUsage = [
  "  lervo agent memory promote <memory-id> [--root <path>] [--json]",
  "  lervo agent memory retire <memory-id> [--root <path>] [--json]",
].join("\n");

const MEMORY_ID = /^memory_[a-f0-9]{24}$/u;

class AgentMemoryPromoteUsageError extends Error {}

/**
 * `lervo agent memory retire <memory-id>`: puts an entry to rest, such as a lesson that rose or an
 * offer the owner declines (ADR-0693). It is a new version, so the earlier one stays in history,
 * and recording the subject again brings it back.
 */
async function retire(
  io: CliIo,
  root: string | undefined,
  itemId: string,
  json: boolean,
  environment: NodeJS.ProcessEnv,
) {
  const roots = await resolveCommandRoots(resolve(io.cwd, root ?? "."));
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    const found = (await readAgentMemory(storage, null)).entries.find(
      (stored) => stored.itemId === itemId,
    );
    if (found === undefined)
      throw new AgentMemoryPromoteUsageError(`No current memory entry ${itemId}.`);
    // The notice comes first: a retire the owner cannot see afterwards never happens.
    await noticeOwnerAct(roots.evidenceRoot, environment, {
      kind: "retire",
      itemId,
      undo:
        found.entry.level === "agent"
          ? "none from the owner's terminal: the entry wakes when its own agent records the subject again"
          : "none yet: no command restores a retired team lesson",
    });
    const at = new Date().toISOString();
    const recorded = await recordAgentMemory(storage, {
      entry: { ...found.entry, dormant: { reason: "retired", at }, recordedAt: at },
      checkEvidence: async () => ({ verdict: "verified" }),
    });
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, ...recorded }, null, 2)}\n`
        : `Retired ${itemId} (store version ${recorded.version}); it is no longer delivered.\n`,
    );
    return 0;
  } finally {
    await storage.close();
  }
}

/**
 * The owner's message an entry came from. Only the owner's correction routed to an agent has one,
 * and only while that message is among the owner's kept turns: words the owner sent in the app in
 * the last seven days. A team lesson is the agents' words, and an agent's entry its own, so neither
 * becomes an owner rule this way; the owner says it in the app instead.
 */
async function ownerWordsOf(
  root: string,
  itemId: string,
  entry: AgentMemoryEntry,
): Promise<OwnerTurn> {
  const { origin, workDigest } = entry.source;
  if (origin !== "owner_feedback")
    throw new CommandFailure(
      origin === "rise" ? "memory_not_owner_words" : "memory_not_owner_feedback",
      origin === "rise"
        ? `${itemId} is the team's lesson, not the owner's words, so it cannot become an owner rule. If it is a rule for every agent, say it in the app in your own words.`
        : `${itemId} is an agent's own entry, not the owner's correction, so it cannot become an owner rule.`,
    );
  const owner =
    workDigest === null ? null : await findOwnerTurnByDigest(root, workDigest, new Date());
  if (owner === null)
    throw new CommandFailure(
      "memory_not_owner_words",
      `The message ${itemId} came from is not among the messages you sent in the app in the last seven days, so Lervo cannot show it is yours. If it is a rule for every agent, say it again in the app.`,
    );
  return owner;
}

/**
 * `lervo agent memory promote <memory-id>`: the undo of ADR-0693's routing of owner feedback to one
 * agent's memory. It queues the owner's message the entry came from for owner-turn capture, with
 * no agent, so it is assessed as a rule for every agent and cross-checked like any other. The
 * memory entry stays; the owner retires it the way they retire a rule.
 */
export async function runAgentMemoryPromoteCommand(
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
      options: { root: { type: "string" }, json: { type: "boolean" } },
    });
    const [action, itemId] = positionals;
    if (
      (action !== "promote" && action !== "retire") ||
      itemId === undefined ||
      !MEMORY_ID.test(itemId) ||
      positionals.length !== 2
    )
      throw new AgentMemoryPromoteUsageError("Name the memory entry, such as memory_….");
    // Promoting text into an owner rule, and retiring entries, are the owner's acts alone.
    await requireOwnerTerminal(environment);
    if (action === "retire") return await retire(io, values.root, itemId, json, environment);
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    let owner: OwnerTurn;
    try {
      const found = (await readAgentMemory(storage, null)).entries.find(
        (stored) => stored.itemId === itemId,
      );
      if (found === undefined)
        throw new AgentMemoryPromoteUsageError(`No current memory entry ${itemId}.`);
      owner = await ownerWordsOf(roots.evidenceRoot, itemId, found.entry);
    } finally {
      await storage.close();
    }
    // The notice comes first: a promote the owner cannot see afterwards never happens.
    await noticeOwnerAct(roots.evidenceRoot, environment, {
      kind: "promote",
      itemId,
      undo: "lervo knowledge instruction retire <the rule it produces>",
    });
    // The owner's own message is assessed, never the entry's text, which a check wrote.
    const queued = await enqueueInstructionCapture({
      repositoryRoot: roots.evidenceRoot,
      source: "terminal_prompt",
      provider: null,
      ownerTurn: owner.turn,
      precedingAgentTurn: owner.precedingAgentTurn,
      retained: true,
      ownerVerified: true,
      ...(owner.messageId === undefined ? {} : { messageIds: [owner.messageId] }),
      now: new Date(),
    });
    if (queued.status === "queued") await requestKnowledgeResidentCycle(roots.evidenceRoot);
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, itemId, capture: queued }, null, 2)}\n`
        : queued.status === "queued" || queued.status === "already_queued"
          ? `Queued ${itemId} for owner-rule capture. The knowledge resident assesses it as a rule for every agent in its next cycle; if it finds no new rule in it, no rule appears, and the memory entry stays either way.\n`
          : `Nothing was queued: ${queued.reason}.\n`,
    );
    return queued.status === "queued" || queued.status === "already_queued" ? 0 : 1;
  } catch (error) {
    if (error instanceof AgentMemoryPromoteUsageError || error instanceof TypeError) {
      io.stderr(`${error.message}\n${agentMemoryPromoteUsage}\n`);
      return 1;
    }
    writeCommandError(io, error, { json });
    return 1;
  }
}
