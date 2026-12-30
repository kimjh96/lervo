// The private directories hooks keep a session's turn state in, under the repository's evidence
// root. Every one is the owner's alone and is reached through no link, so nothing else on the host
// can place or redirect what a hook reads back.
import { lstat, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

/** The directory `name` of `root`'s terminal integration state; throws when it is absent or unsafe. */
export async function terminalIntegrationDirectory(
  root: string,
  name:
    | "open-turns"
    | "stopped-turns"
    | "held-turns"
    | "session-start"
    | "turn-settlements"
    | "turn-reached",
  create: boolean,
): Promise<string> {
  let directory = root;
  for (const segment of [".lervo", "state", "terminal-integration", name]) {
    directory = resolve(directory, segment);
    if (create)
      await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    const stats = await lstat(directory);
    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new Error(`Unsafe terminal integration directory: ${name}.`);
  }
  return directory;
}

const DIGEST_PREFIX = "sha256:";
/** The name of a session's one file in such a directory: its digest's hexadecimal part. */
export function terminalSessionFileName(providerSessionDigest: string): string {
  return `ses_${providerSessionDigest.slice(DIGEST_PREFIX.length)}`;
}
