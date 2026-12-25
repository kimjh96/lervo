// The backed-up files of a knowledge store restore (migration.md "Rollback"): which ones the base
// branch held, where their bytes come from, and putting back the ones a checkout lacks.
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { sha256, type KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import {
  remoteOf,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import {
  GIT_SYMLINK_MODE,
  fetchBaseRevision,
  readBlobs,
  treeEntries,
} from "./knowledge-store-migration-git.js";
import {
  readKnowledgeStoreMigrationBackup,
  type KnowledgeStoreMigrationBackupFile,
} from "./knowledge-store-migration-records.js";
import { readKnowledgeContent } from "./knowledge-store.js";

type BackupFile = KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array };

/**
 * The paths the plan read from its base branch: base-tree items, and every companion, which
 * planning takes only from the base tree, even for an item a publication pull request added or
 * changed. Such an item's own path is not one; that pull request carries it.
 */
export function baseTreePaths(plan: KnowledgeStoreMigrationPlan): Set<string> {
  return new Set(
    plan.items.flatMap((item) => [
      ...(item.from.source === "base_tree" ? [item.path] : []),
      ...item.companions,
    ]),
  );
}

/** The records the plan took from the checkout's folder; no commit ever held them. */
export function checkoutPaths(plan: KnowledgeStoreMigrationPlan): Set<string> {
  return new Set(
    plan.items.filter((item) => item.from.source === "checkout").map((item) => item.path),
  );
}

/**
 * The backed-up files at these paths of the plan, or on a host without the backup, such as one
 * that imported the store, the same bytes from the store's CAS and the plan's base revision.
 */
export async function backedUpFiles(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
  paths: ReadonlySet<string>,
): Promise<BackupFile[]> {
  if (paths.size === 0) return [];
  try {
    const backup = await readKnowledgeStoreMigrationBackup({
      projectId: context.storage.manifest.projectId,
      planId: plan.planId,
    });
    return backup.filter((file) => paths.has(file.path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const items = await Promise.all(
    plan.items
      .filter((item) => paths.has(item.path))
      .map(async (item) => ({
        path: item.path,
        contentHash: item.contentHash,
        mode: "100644",
        bytes: await readKnowledgeContent(context.storage, item.contentHash),
      })),
  );
  const companions = plan.items
    .flatMap((item) => item.companions)
    .filter((path) => paths.has(path));
  if (companions.length === 0) return items;
  await fetchBaseRevision(context.repositoryRoot, remoteOf(context), plan.baseBranch);
  const entries = await treeEntries(context.repositoryRoot, plan.baseRevision, companions);
  const blobs = await readBlobs(
    context.repositoryRoot,
    entries.map((entry) => entry.blob),
  );
  return [
    ...items,
    ...entries.map((entry) => {
      const bytes = new Uint8Array(blobs.get(entry.blob)!);
      return { path: entry.path, contentHash: sha256(bytes), mode: entry.mode, bytes };
    }),
  ];
}

async function currentHash(path: string, isLink: boolean): Promise<string | null> {
  try {
    const bytes = isLink ? new TextEncoder().encode(await readlink(path)) : await readFile(path);
    return sha256(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/**
 * Creates `target` whole or not at all: an interrupted restore never leaves part of a file, which
 * its next run would keep as someone's work. `false` when the path appeared meanwhile.
 */
async function createWhole(
  repositoryRoot: string,
  target: string,
  bytes: Uint8Array,
): Promise<boolean> {
  // Local state is ignored by Git, so a temporary file an interruption leaves is never committed.
  const directory = resolve(repositoryRoot, ".lervo/state/knowledge");
  const temporary = resolve(directory, `restore-${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await link(temporary, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Puts each backed-up file back where the checkout lacks it. A file the checkout holds with
 * other bytes may be someone's work in progress, so it is kept and reported, never overwritten.
 */
export async function restoreMissingFiles(repositoryRoot: string, files: readonly BackupFile[]) {
  const restoredFiles: string[] = [];
  const keptFiles: string[] = [];
  for (const file of files) {
    const target = resolve(repositoryRoot, file.path);
    const isLink = file.mode === GIT_SYMLINK_MODE;
    const current = await currentHash(target, isLink);
    if (current === file.contentHash) continue;
    if (
      current !== null ||
      (await lstat(target).then(
        () => true,
        () => false,
      ))
    ) {
      keptFiles.push(file.path);
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    if (isLink) await symlink(new TextDecoder("utf8").decode(file.bytes), target);
    else if (!(await createWhole(repositoryRoot, target, file.bytes))) {
      keptFiles.push(file.path);
      continue;
    }
    restoredFiles.push(file.path);
  }
  return { restoredFiles, keptFiles };
}
