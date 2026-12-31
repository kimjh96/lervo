import { lstat, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { lervoRelativePaths } from "@lervo/project";

import { fileStamp } from "./file-stamp.js";
import { canonicalJson, sha256 } from "./integrity.js";

/** Where the generated knowledge of a checkout stands. */
const GENERATED_KNOWLEDGE = dirname(lervoRelativePaths.knowledgeInventory);
/** Holds the shards of the concepts, whose files grow with the documents. */
const CONCEPTS = lervoRelativePaths.knowledgeStructuralConcepts;

/**
 * The generated knowledge of a checkout as one digest (ADR-1180). It holds the stat stamp of each
 * entry and no bytes. Of a concept shard it holds the folder alone: a shard is named by two
 * hexadecimal digits, so the digest costs the same however many concepts there are. It differs
 * after a write to any other file, and after a concept came, went, or was replaced. A concept that
 * was written in place is not seen. Rejects when an entry cannot be looked at.
 */
export async function generatedKnowledgeDigest(repositoryRoot: string): Promise<string> {
  return sha256(canonicalJson(await stampsUnder(repositoryRoot, GENERATED_KNOWLEDGE)));
}

async function stampsUnder(root: string, path: string): Promise<string[][]> {
  const absolute = resolve(root, path);
  const stats = await lstat(absolute, { bigint: true }).catch(noneWhenAbsent);
  if (stats === null) return [];
  const own = [path, fileStamp(stats)];
  if (!stats.isDirectory() || dirname(path) === CONCEPTS) return [own];
  // The next look sees an entry that went while these were listed: it moved the folder's stamp.
  const names = (await readdir(absolute).catch(noneWhenAbsent)) ?? [];
  const inside = await Promise.all(
    names.sort(inOneOrder).map((name) => stampsUnder(root, `${path}/${name}`)),
  );
  return [own, ...inside.flat()];
}

function noneWhenAbsent(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
}
