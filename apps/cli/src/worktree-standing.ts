// Whether a worktree still stands, and whether it is the one a record speaks of: another may have
// been made at the same path since (ADR-0964).
import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

const isAbsent = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** Whether something is at the path; what cannot be looked at counts as there. */
export const stands = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    (error: unknown) => !isAbsent(error),
  );

/**
 * When Git made the linked worktree at the path, which no later one there shares, or null when none
 * is registered from there. Git writes `commondir` once, as it adds the worktree.
 */
export async function worktreeMadeAt(path: string): Promise<string | null> {
  try {
    const [, directory] =
      /^gitdir: (.+)$/mu.exec(await readFile(resolve(path, ".git"), "utf8")) ?? [];
    if (directory === undefined) return null;
    const made = await stat(resolve(path, directory, "commondir"), { bigint: true });
    return String(made.mtimeNs);
  } catch (error) {
    if (isAbsent(error)) return null;
    throw error;
  }
}
