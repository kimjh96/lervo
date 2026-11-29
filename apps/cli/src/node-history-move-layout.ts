import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import {
  localProcessIdentity,
  readStoreMoveMarker,
  STORE_MOVE_MARKER_NAME,
  type StoreMoveMarker,
} from "@lervo/project-storage";

/**
 * ADR-0679: how a history move treats each entry of `.lervo/data`.
 *
 * - Carried: the event history and the files that describe how to read and write it. The source
 *   keeps its bytes; the target's own copies are quarantined first.
 * - Per root: live coordination of the checkout itself. Work admission binds the Node of each root
 *   (ADR-0672), and the repository source gate is the lock concurrent source operations hold now;
 *   its only row is a constant marker, so carrying it would split the lock and carry nothing.
 * - Source only: recovery copies of the source's own history. They stay where they were taken.
 */
export const CARRIED_ENTRIES = [
  "events.sqlite",
  "cas",
  "event-contract.json",
  "effect-notices.json",
  "report-storage.json",
] as const;
const EVENT_SIDECARS = ["events.sqlite-wal", "events.sqlite-shm", "events.sqlite-journal"];
const PER_ROOT_ENTRIES = [
  "node-work-admission.sqlite",
  "node-work-admission.sqlite-wal",
  "node-work-admission.sqlite-shm",
  "node-work-admission.sqlite-journal",
  "repository-source-gate.sqlite",
  "repository-source-gate.sqlite-journal",
];
const SOURCE_ONLY_ENTRIES = ["backups", "event-writer-backups"];
/** Where the target's carried copies are prepared, inside its data directory and filesystem. */
export const STAGING_ENTRY = ".history-move-staging";

export interface SourceStoreLayout {
  carried: string[];
  kept: string[];
  /** Entries this release has no rule for; a plan with any of them is blocked. */
  unrecognized: string[];
}

async function entries(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function dataDirectory(root: string): string {
  return resolveProjectPaths(root).data;
}

/** Read-only: which source entries the move carries, keeps, or cannot classify. */
export async function classifySourceStore(root: string): Promise<SourceStoreLayout> {
  const layout: SourceStoreLayout = { carried: [], kept: [], unrecognized: [] };
  for (const name of await entries(dataDirectory(root))) {
    if ((CARRIED_ENTRIES as readonly string[]).includes(name)) layout.carried.push(name);
    else if ([...EVENT_SIDECARS, ...PER_ROOT_ENTRIES, ...SOURCE_ONLY_ENTRIES].includes(name))
      layout.kept.push(name);
    else layout.unrecognized.push(name);
  }
  return layout;
}

/** Read-only: the target entries quarantine moves aside, which is every entry not per root. */
export async function quarantinedTargetEntries(root: string): Promise<string[]> {
  return (await entries(dataDirectory(root))).filter(
    (name) => ![...PER_ROOT_ENTRIES, STORE_MOVE_MARKER_NAME, STAGING_ENTRY].includes(name),
  );
}

export function storeMoveMarker(root: string): StoreMoveMarker | "unreadable" | null {
  return readStoreMoveMarker(resolveProjectPaths(root).eventDatabase);
}

async function writeOwnerOnly(path: string, content: string): Promise<void> {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function writeMovingMarker(
  root: string,
  role: "source" | "target",
  moveId: string,
  now: Date,
): Promise<void> {
  const data = dataDirectory(root);
  await mkdir(data, { recursive: true, mode: 0o700 });
  const marker: StoreMoveMarker = {
    schemaVersion: 1,
    state: "moving",
    role,
    moveId,
    startedAt: now.toISOString(),
    mover: localProcessIdentity(),
  };
  await writeOwnerOnly(resolve(data, STORE_MOVE_MARKER_NAME), `${JSON.stringify(marker)}\n`);
}

export async function writeMovedMarker(
  root: string,
  marker: Extract<StoreMoveMarker, { state: "moved" }>,
): Promise<void> {
  await writeOwnerOnly(
    resolve(dataDirectory(root), STORE_MOVE_MARKER_NAME),
    `${JSON.stringify(marker, null, 2)}\n`,
  );
}

export async function removeStoreMoveMarker(root: string): Promise<void> {
  await rm(resolve(dataDirectory(root), STORE_MOVE_MARKER_NAME), { force: true });
}

export interface TargetQuarantine {
  /** Absolute directory holding `data/` (the quarantined entries) and `quarantine.json`. */
  directory: string;
  entries: string[];
}

/** Git never shows quarantined stores: the directory ignores itself on first use. */
async function ensureQuarantineRoot(root: string): Promise<string> {
  const quarantine = resolve(resolveProjectPaths(root).lervoRoot, "quarantine");
  await mkdir(quarantine, { recursive: true, mode: 0o700 });
  await writeFile(resolve(quarantine, ".gitignore"), "*\n", { mode: 0o600, flag: "wx" }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    },
  );
  return quarantine;
}

/**
 * Moves every non-per-root entry of the target's data directory aside, never deleting one.
 * The marker stays in place throughout, so no writer can recreate a store in the gap.
 */
export async function quarantineTargetStore(
  root: string,
  moveId: string,
  now: Date,
): Promise<TargetQuarantine> {
  const names = await quarantinedTargetEntries(root);
  const stamp = now
    .toISOString()
    .replaceAll(":", "")
    .replace(/\.\d+Z$/u, "Z");
  const directory = resolve(await ensureQuarantineRoot(root), `${stamp}-${moveId}`);
  await mkdir(resolve(directory, "data"), { recursive: true, mode: 0o700 });
  await writeOwnerOnly(
    resolve(directory, "quarantine.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        kind: "node_history_move_quarantine",
        moveId,
        quarantinedAt: now.toISOString(),
        reason: "The checkout received the event history of the checkout its Node moved from.",
        entries: names,
      },
      null,
      2,
    )}\n`,
  );
  const moved: string[] = [];
  try {
    for (const name of names) {
      await rename(resolve(dataDirectory(root), name), resolve(directory, "data", name));
      moved.push(name);
    }
  } catch (error) {
    await restoreQuarantinedEntries(root, { directory, entries: moved });
    throw error;
  }
  return { directory, entries: names };
}

/** Puts quarantined entries back; the place they return to must be empty. */
export async function restoreQuarantinedEntries(
  root: string,
  quarantine: TargetQuarantine,
): Promise<void> {
  for (const name of quarantine.entries) {
    const destination = resolve(dataDirectory(root), name);
    if ((await lstat(destination).catch(() => null)) !== null)
      throw new Error("A quarantined entry's place is occupied.");
    await rename(resolve(quarantine.directory, "data", name), destination);
  }
}

/** Moves carried entries out of the target, into the quarantine, when they gained records. */
export async function setCarriedEntriesAside(
  root: string,
  quarantine: TargetQuarantine,
  disposition: "delete" | "keep",
): Promise<void> {
  const aside = resolve(quarantine.directory, "carried-data");
  if (disposition === "keep") await mkdir(aside, { recursive: true, mode: 0o700 });
  for (const name of [...CARRIED_ENTRIES, ...EVENT_SIDECARS, STAGING_ENTRY]) {
    const path = resolve(dataDirectory(root), name);
    if ((await lstat(path).catch(() => null)) === null) continue;
    if (disposition === "keep" && name !== STAGING_ENTRY) await rename(path, resolve(aside, name));
    else await rm(path, { recursive: true, force: true });
  }
}
