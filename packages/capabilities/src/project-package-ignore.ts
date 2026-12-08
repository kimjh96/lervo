import { lstat, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const PROJECT_CAPABILITY_IGNORE =
  "# Lervo: project capability packages are host-local state (ADR-0775).\n*\n";

/**
 * Whether the project capabilities folder keeps its packages out of Git (ADR-0775): `marked` when
 * an ignore file is there, Lervo's or the owner's; `pending` when the folder exists without one, as
 * in a checkout that installed packages before the rule; `absent` when there is no folder yet.
 */
export type ProjectCapabilityIgnore = "marked" | "pending" | "absent";

export async function projectCapabilityIgnore(
  repositoryRoot: string,
): Promise<ProjectCapabilityIgnore> {
  const folder = resolve(repositoryRoot, ".lervo/capabilities");
  for (const [path, found] of [
    [resolve(folder, ".gitignore"), "marked"],
    [folder, "pending"],
  ] as const) {
    try {
      await lstat(path);
      return found;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return "absent";
}

/** Marks the project capabilities folder host-local, keeping an ignore file already there. */
export async function keepProjectCapabilitiesLocal(repositoryRoot: string): Promise<void> {
  const folder = resolve(repositoryRoot, ".lervo/capabilities");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  try {
    await writeFile(resolve(folder, ".gitignore"), PROJECT_CAPABILITY_IGNORE, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
