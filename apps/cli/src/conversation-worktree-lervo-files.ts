// Lervo's own files in a finished conversation's worktree (ADR-0700): its state and data under
// `.lervo/`, and local settings that hold only its claim handler. They never keep a worktree: the
// close carries them out before the worktree goes, beside what brings it back, and puts them back
// when it does not go.
import { cp, lstat, mkdir, readdir, readFile, rename, rm, rmdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { holdsOnlyClaimHandler } from "@lervo/repository-knowledge";

/** Lervo's directories, which its own commands write and Git ignores. */
const DIRECTORIES = [".lervo/state", ".lervo/data"];
/** Local settings where a workspace start writes the claim handler (`claim-handler-settings.ts`). */
const LOCAL_SETTINGS = ".claude/settings.local.json";
const OWN = [...DIRECTORIES, LOCAL_SETTINGS];
/** Settings larger than this are not the handler Lervo writes. */
const MAXIMUM_SETTINGS_BYTES = 1024 * 1024;

async function onlyClaimHandler(path: string): Promise<boolean> {
  const found = await lstat(path);
  if (!found.isFile() || found.size > MAXIMUM_SETTINGS_BYTES) return false;
  return holdsOnlyClaimHandler(await readFile(path, "utf8"));
}

/**
 * The paths of Lervo's own files an entry Git ignores stands for, or null when it holds anything
 * else. A directory Git ignores whole stands for them only when nothing else is in it.
 */
export async function lervoFilesOf(worktree: string, entry: string): Promise<string[] | null> {
  const path = entry.replace(/\/+$/u, "");
  if (DIRECTORIES.includes(path)) return [path];
  if (path === LOCAL_SETTINGS)
    return (await onlyClaimHandler(resolve(worktree, path))) ? [path] : null;
  if (!OWN.some((own) => own.startsWith(`${path}/`))) return null;
  const found: string[] = [];
  for (const name of (await readdir(resolve(worktree, path))).sort()) {
    const inside = await lervoFilesOf(worktree, `${path}/${name}`);
    if (inside === null) return null;
    found.push(...inside);
  }
  return found;
}

/** Moves a file or directory, across file systems too. */
async function move(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    await cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
  }
}

export interface CarriedLervoFiles {
  /** Puts every carried file back where it was. */
  bringBack(): Promise<void>;
}

/** Some of Lervo's files did not move; `broughtBack` tells whether those that did went back. */
export class LervoFilesNotCarried extends Error {
  constructor(readonly broughtBack: boolean) {
    super("Lervo's own files could not be carried out of the worktree.");
  }
}

/** Removes `directory` and the directories in it when no file is left in any of them. */
export async function removeIfEmpty(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
  if (entries === null) return;
  for (const entry of entries)
    if (entry.isDirectory()) await removeIfEmpty(resolve(directory, entry.name));
  await rmdir(directory).catch(() => undefined);
}

/**
 * Moves `paths` of the worktree to the same places under `keep`. When one does not move, those
 * that did go back first, and it throws `LervoFilesNotCarried`.
 */
export async function carryLervoFiles(
  worktree: string,
  paths: readonly string[],
  keep: string,
): Promise<CarriedLervoFiles> {
  const carried: string[] = [];
  const bringBack = async () => {
    for (const path of carried.splice(0).reverse())
      await move(resolve(keep, path), resolve(worktree, path));
  };
  try {
    for (const path of paths) {
      await move(resolve(worktree, path), resolve(keep, path));
      carried.push(path);
    }
  } catch {
    const broughtBack = await bringBack().then(
      () => true,
      () => false,
    );
    throw new LervoFilesNotCarried(broughtBack);
  }
  return { bringBack };
}
