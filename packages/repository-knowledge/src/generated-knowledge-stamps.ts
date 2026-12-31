import { lstat, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { lervoRelativePaths } from "@lervo/project";

import { fileStamp } from "./file-stamp.js";
import { canonicalJson, sha256 } from "./integrity.js";

/** Where the generated knowledge of a checkout stands. */
const GENERATED_KNOWLEDGE = dirname(lervoRelativePaths.knowledgeInventory);
/**
 * The inventory and its like, the kinds of structural knowledge, and the shards of each kind. A
 * shard is named by two hexadecimal digits, so this many levels stay bounded however many files
 * the shards hold.
 */
const STAMPED_LEVELS = 3;

/**
 * The generated knowledge of a checkout as one digest (ADR-1180). It holds the stat stamp of each
 * entry down to the shards and no bytes, so it costs the same however many files the shards hold.
 * It differs after a write to a file above them, and after a file in a shard came, went, or was
 * replaced. A file of a shard that was written in place is not seen. Rejects when an entry cannot
 * be looked at.
 */
export async function generatedKnowledgeDigest(repositoryRoot: string): Promise<string> {
  return sha256(canonicalJson(await stampsUnder(repositoryRoot, GENERATED_KNOWLEDGE, 0)));
}

async function stampsUnder(root: string, path: string, level: number): Promise<string[][]> {
  const absolute = resolve(root, path);
  const stats = await lstat(absolute, { bigint: true }).catch(noneWhenAbsent);
  if (stats === null) return [];
  const own = [path, fileStamp(stats)];
  if (level === STAMPED_LEVELS || !stats.isDirectory()) return [own];
  // The next look sees an entry that went while these were listed: it moved the folder's stamp.
  const names = (await readdir(absolute).catch(noneWhenAbsent)) ?? [];
  const inside = await Promise.all(
    names.sort(inOneOrder).map((name) => stampsUnder(root, `${path}/${name}`, level + 1)),
  );
  return [own, ...inside.flat()];
}

function noneWhenAbsent(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
}
