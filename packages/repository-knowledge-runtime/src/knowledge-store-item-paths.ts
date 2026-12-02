// The repository path of each moved knowledge item (ADR-0687). Migration names an imported item by
// its former path's digest and keeps the path in the alias table. An item convergence stores later
// has no alias, so harvest writes a `knowledge_path` item beside it, in the same version: one per
// item, so two harvests never overwrite each other's paths. Where both name an item, its
// `knowledge_path` item wins, because it was written with the item's latest content.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  sha256,
  type KnowledgeReadItemKind,
  type KnowledgeStoreLedger,
} from "@lervo/repository-knowledge";

import { readKnowledgeAliases } from "./knowledge-store-migration-aliases.js";
import { readKnowledgeContent } from "./knowledge-store.js";

/** Items that are never a repository file in a convergence view. */
const NOT_FILES: ReadonlySet<KnowledgeReadItemKind> = new Set([
  "owner_rule",
  "learned_skill",
  "rule_profile",
  "agent_memory",
  "document_proposal",
  "knowledge_path",
]);

export interface KnowledgePathRecord {
  schemaVersion: 1;
  itemId: string;
  path: string;
}

export function knowledgePathItemId(itemId: string): string {
  return `path_${sha256(itemId).slice(7, 31)}`;
}

export function encodeKnowledgePath(record: KnowledgePathRecord): Uint8Array {
  return new TextEncoder().encode(`${canonicalJson(record)}\n`);
}

function parseKnowledgePath(bytes: Uint8Array): KnowledgePathRecord | null {
  try {
    const value = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(bytes),
    ) as Partial<KnowledgePathRecord> | null;
    return value?.schemaVersion === 1 &&
      typeof value.itemId === "string" &&
      typeof value.path === "string"
      ? (value as KnowledgePathRecord)
      : null;
  } catch {
    return null;
  }
}

/** Each live file item's repository path, by item ID. An item with no known path is absent. */
export async function readKnowledgeItemPaths(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  for (const [path, itemId] of await readKnowledgeAliases(storage)) paths.set(itemId, path);
  for (const item of ledger.items.values()) {
    if (item.kind !== "knowledge_path") continue;
    const record = parseKnowledgePath(await readKnowledgeContent(storage, item.contentHash));
    if (record !== null && knowledgePathItemId(record.itemId) === item.itemId)
      paths.set(record.itemId, record.path);
  }
  for (const itemId of [...paths.keys()]) {
    const item = ledger.items.get(itemId);
    if (item === undefined || NOT_FILES.has(item.kind)) paths.delete(itemId);
  }
  return paths;
}
