import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  enqueueInstructionCapture,
  readAgentMemory,
  requestKnowledgeResidentCycle,
} from "@lervo/repository-knowledge-runtime";

import { writeCommandError } from "./command-error-output.js";
import { resolveCommandRoots } from "./terminal-roots.js";
import type { CliIo } from "./types.js";

export const agentMemoryPromoteUsage =
  "  lervo agent memory promote <memory-id> [--root <path>] [--json]";

const MEMORY_ID = /^memory_[a-f0-9]{24}$/u;

class AgentMemoryPromoteUsageError extends Error {}

/**
 * `lervo agent memory promote <memory-id>`: the undo of ADR-0693's routing of owner feedback to one
 * agent's memory. It queues the entry's text for owner-turn capture as the owner's own turn, with
 * no agent, so it is assessed as a rule for every agent and cross-checked like any other. The
 * memory entry stays; the owner retires it the way they retire a rule.
 */
export async function runAgentMemoryPromoteCommand(args: string[], io: CliIo): Promise<number> {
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
      action !== "promote" ||
      itemId === undefined ||
      !MEMORY_ID.test(itemId) ||
      positionals.length !== 2
    )
      throw new AgentMemoryPromoteUsageError("Name the memory entry to promote, such as memory_….");
    const roots = await resolveCommandRoots(resolve(io.cwd, values.root ?? "."));
    const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
    let text: string;
    try {
      const found = (await readAgentMemory(storage, null)).entries.find(
        (stored) => stored.itemId === itemId,
      );
      if (found === undefined)
        throw new AgentMemoryPromoteUsageError(`No current memory entry ${itemId}.`);
      text = found.entry.text;
    } finally {
      await storage.close();
    }
    const queued = await enqueueInstructionCapture({
      repositoryRoot: roots.evidenceRoot,
      source: "terminal_prompt",
      provider: null,
      ownerTurn: text,
      precedingAgentTurn: null,
      retained: true,
      now: new Date(),
    });
    if (queued.status === "queued") await requestKnowledgeResidentCycle(roots.evidenceRoot);
    io.stdout(
      json
        ? `${JSON.stringify({ schemaVersion: 1, itemId, capture: queued }, null, 2)}\n`
        : queued.status === "queued" || queued.status === "already_queued"
          ? `Queued ${itemId} for owner-rule capture; the knowledge resident assesses it as a rule for every agent in its next cycle.\n`
          : `Nothing was queued: ${"reason" in queued ? queued.reason : queued.status}.\n`,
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
