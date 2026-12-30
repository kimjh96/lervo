// The files that an earlier generation wrote and the next one no longer does.
import { lstat, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import { allInOrder } from "./all-in-order.js";
import { sha256 } from "./integrity.js";
import type { RecordedGenerations } from "./recorded-generations.js";
import { structuralManifestPath } from "./structural-projection.js";
import { RepositoryKnowledgeError, type KnowledgeFileOperation } from "./types.js";

/**
 * Deletes the generated files and manifests of an earlier plan that this one no longer writes. A
 * recorded path that `stays` is not looked at. Any other is, and one that leaves the repository or
 * cannot be read is refused.
 */
export async function staleGeneratedOperations(
  root: string,
  previous: Pick<RecordedGenerations, "structuralPaths" | "structuralManifestPaths" | "hashes">,
  stays: (path: string) => boolean,
): Promise<KnowledgeFileOperation[]> {
  const stale = new Set([
    ...[...previous.structuralPaths].filter((path) => !stays(path)),
    ...previous.structuralManifestPaths,
  ]);
  stale.delete(structuralManifestPath);
  const operations = await allInOrder(
    [...stale].map((path) =>
      inspectDeleteOperation({ root, path, previousHashes: previous.hashes }),
    ),
  );
  return operations.filter((operation) => operation !== null);
}

async function inspectDeleteOperation(input: {
  root: string;
  path: string;
  previousHashes: RecordedGenerations["hashes"];
}): Promise<KnowledgeFileOperation | null> {
  const absolute = resolve(input.root, input.path);
  const fromRoot = relative(input.root, absolute);
  if (fromRoot.startsWith(`..${sep}`) || fromRoot === "..") {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Delete path escapes the repository: ${input.path}`,
    );
  }
  try {
    const stats = await lstat(absolute);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    const currentHash = sha256(await readFile(absolute));
    if (input.previousHashes.get(input.path)?.has(currentHash) !== true) return null;
    return {
      path: input.path,
      action: "delete",
      ownership: "lervo_generated",
      mediaType: input.path.endsWith(".md")
        ? "text/markdown"
        : input.path.endsWith(".yaml")
          ? "application/yaml"
          : input.path.endsWith("/.gitignore")
            ? "text/plain"
            : "application/json",
      expectedCurrentHash: currentHash,
      desiredHash: sha256("lervo:absent\n"),
      replacesLervoBytes: true,
      reason: "no_longer_generated",
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
