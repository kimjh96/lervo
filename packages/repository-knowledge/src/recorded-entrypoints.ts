import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "./integrity.js";

/** The root file every agent reads its instructions from; provider entrypoints import it. */
export const INSTRUCTION_ENTRYPOINT_PATH = "AGENTS.md";

/** The root entrypoints a structural generation may write, which people edit as well. */
const rootEntrypointPaths: readonly string[] = ["README.md", INSTRUCTION_ENTRYPOINT_PATH];

export function isRootEntrypoint(path: string): boolean {
  return rootEntrypointPaths.includes(path);
}

/**
 * The recorded root entrypoints that are no longer Lervo's (ADR-0975): their bytes equal none of
 * the hashes a generation recorded, so someone else wrote them and the repository owns them. A
 * missing entrypoint is still Lervo's to write. One that is not a regular file is not judged by what
 * it points to: it stays recorded, migration keeps it, and the bridge refuses it.
 */
export async function repositoryOwnedEntrypoints(
  root: string,
  recordedHashes: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<string[]> {
  const owned: string[] = [];
  for (const path of rootEntrypointPaths) {
    const hashes = recordedHashes.get(path);
    if (hashes === undefined) continue;
    const bytes = await regularFileBytes(resolve(root, path));
    if (bytes !== null && !hashes.has(sha256(bytes))) owned.push(path);
  }
  return owned;
}

async function regularFileBytes(path: string): Promise<Uint8Array | null> {
  try {
    return (await lstat(path)).isFile() ? await readFile(path) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
