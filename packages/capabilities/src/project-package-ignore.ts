import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * The ignore file that keeps the project capability folder out of Git. Its own `*` covers itself,
 * so marking the folder leaves no untracked bytes either.
 */
const PROJECT_CAPABILITY_IGNORE =
  "# Lervo: project capability packages are host-local state (ADR-0774).\n*\n";

/**
 * ADR-0774: project capability packages are host-local state, rebuilt from `.agents/skills` or
 * installed again, so the folder ignores itself before its first package lands. An ignore file
 * already there, Lervo's or the owner's, is left as it is.
 */
export async function keepProjectCapabilitiesLocal(repositoryRoot: string): Promise<void> {
  const folder = resolve(repositoryRoot, ".lervo/capabilities");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  try {
    await writeFile(resolve(folder, ".gitignore"), PROJECT_CAPABILITY_IGNORE, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
