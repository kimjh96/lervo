// Which agent each item of agents' memory belongs to, kept in a file beside the store, so a command
// that reads one agent's entries opens no other agent's texts (pli_dd8c5c87). An entry names its
// agent only in its text, and a new process used to open every agent's texts to find one agent's.
//
// The ID of an agent's own entry is the hash of its agent and subject, so an owner once read never
// changes and the file cannot go stale; it can only lack newer items, whose texts say it again. The
// file is a rebuildable projection of the store (invariant 4): without it every text is read once.
import { join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  agentMemoryItemId,
  sha256,
  type AgentMemoryEntry,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import {
  noteKeptFoldWrite,
  readKeptFoldFile,
  readKeptFoldNote,
  writeKeptFoldFile,
  type FoldCodeSource,
  type KeptFoldNote,
} from "./kept-fold-file.js";
import { storeMemo } from "./knowledge-store-memo.js";

const OWNERS_FILE = join("agent-memory", "owners.json");
/** Why the owners were last not kept, outside their directory, which may be what refused them. */
const OWNERS_NOTE = "agent-memory-owners-unkept.json";
/** What the file is known by: the same in every bundle, as an item's owner is no code's to decide. */
const OWNERS_FORM: FoldCodeSource = {
  modules: [import.meta.url],
  rules: "agent-memory-owners/1",
};
/** The most texts of unknown owner a new process reads before the owners are kept again. */
export const UNKEPT_OWNERS_LIMIT = 64;

interface Owners {
  byItem: Map<string, string>;
  /** The owners learned since the file was read or written. */
  unkept: number;
  /** The ledger whose entries were last learned from. */
  ledger: KnowledgeStoreLedger | null;
}

const remembered = storeMemo<Owners>();

/** What the file's owners are checked by: a changed owner would hide an entry from its agent. */
function ownersDigest(byItem: ReadonlyMap<unknown, unknown>): string {
  return sha256(JSON.stringify([...byItem]));
}

/** The owners kept beside the store, or none when the file does not hold what was written to it. */
function keptOwners(storeDirectory: string): Map<string, string> {
  const kept = readKeptFoldFile(join(storeDirectory, OWNERS_FILE), OWNERS_FORM);
  const byItem = kept?.ledger.byItem;
  if (!(byItem instanceof Map) || kept?.fields.digest !== ownersDigest(byItem)) return new Map();
  return byItem as Map<string, string>;
}

function ownersOf(storage: KnowledgeStoreStorage): Owners {
  const known = remembered.get(storage);
  if (known !== undefined) return known;
  const byItem = storage.directory === undefined ? new Map() : keptOwners(storage.directory);
  const owners: Owners = { byItem, unkept: 0, ledger: null };
  remembered.set(storage, owners);
  return owners;
}

/**
 * The agent of each item known to be one agent's. An item it lacks is new, unreadable, or a risen
 * lesson, whose ID names no agent.
 */
export function readAgentMemoryOwners(storage: KnowledgeStoreStorage): ReadonlyMap<string, string> {
  return ownersOf(storage).byItem;
}

/** Learns the owners of `entries`, read from `ledger`, and keeps them once enough are new. */
export function learnAgentMemoryOwners(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  entries: readonly { itemId: string; entry: AgentMemoryEntry }[],
): void {
  const owners = ownersOf(storage);
  if (owners.ledger === ledger) return;
  owners.ledger = ledger;
  for (const { itemId, entry } of entries) {
    if (owners.byItem.has(itemId)) continue;
    if (itemId !== agentMemoryItemId(entry.agentId, entry.subject)) continue;
    owners.byItem.set(itemId, entry.agentId);
    owners.unkept += 1;
  }
  if (storage.directory === undefined || owners.unkept < UNKEPT_OWNERS_LIMIT) return;
  // Only items the store has ever held, so the file never outgrows it.
  for (const itemId of owners.byItem.keys())
    if (!ledger.history.has(itemId)) owners.byItem.delete(itemId);
  const write = writeKeptFoldFile(
    join(storage.directory, OWNERS_FILE),
    OWNERS_FORM,
    { digest: ownersDigest(owners.byItem) },
    { byItem: owners.byItem },
  );
  noteKeptFoldWrite(join(storage.directory, OWNERS_NOTE), write, ledger.version);
  if (write === "kept") owners.unkept = 0;
}

/**
 * Why the owners of the store at `storeDirectory` were last not kept, with the store version of
 * that read as `seq`: `null` when they were kept or never tried, `unknown` when the note does not
 * read.
 */
export function readAgentMemoryOwnersNote(storeDirectory: string): KeptFoldNote | "unknown" | null {
  return readKeptFoldNote(join(storeDirectory, OWNERS_NOTE));
}
