import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

/**
 * Private records that were there and did not read, each kept whole here until `RETENTION_MS`
 * passes. The file name says which record it was, by its path from the knowledge state directory,
 * why it did not read, and when it was moved, so listing them opens none.
 */
const PRIVATE_STATE = ".lervo/state";
const KNOWLEDGE_STATE = `${PRIVATE_STATE}/knowledge`;
const PRIVATE_RECORD_SET_ASIDE_ROOT = `${KNOWLEDGE_STATE}/set-aside`;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SEPARATOR = "--";

/**
 * Over the reader's bound, not JSON, not a regular file, JSON its reader does not know, or a file
 * no permission opens.
 */
const SET_ASIDE_REASONS = ["size", "json", "file", "shape", "access"] as const;
export type SetAsideReason = (typeof SET_ASIDE_REASONS)[number];

const NAME = new RegExp(
  `^(?<record>.+)\\.(?<reason>${SET_ASIDE_REASONS.join("|")})\\.(?<at>\\d{13})$`,
  "u",
);

export interface SetAsidePrivateRecord {
  /** The record, and the file it was moved to, both from the repository root. */
  readonly path: string;
  readonly keptAt: string;
  readonly reason: SetAsideReason;
  readonly at: string;
}

/** The records moved aside within the retention, oldest first. */
export async function readSetAsidePrivateRecords(
  root: string,
  now: Date,
): Promise<readonly SetAsidePrivateRecord[]> {
  const names = await readdir(resolve(root, PRIVATE_RECORD_SET_ASIDE_ROOT)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  return names
    .flatMap((name) => {
      const parts = NAME.exec(name)?.groups;
      if (parts === undefined || now.getTime() - Number(parts.at) >= RETENTION_MS) return [];
      return [
        {
          path: posix.join(KNOWLEDGE_STATE, parts.record!.replaceAll(SEPARATOR, "/")),
          keptAt: `${PRIVATE_RECORD_SET_ASIDE_ROOT}/${name}`,
          reason: parts.reason as SetAsideReason,
          at: new Date(Number(parts.at)).toISOString(),
        },
      ];
    })
    .sort((left, right) => inOneOrder(left.at, right.at));
}

/** Removes what the retention has passed. A directory someone put there stays. */
async function prune(directory: string, now: number): Promise<void> {
  for (const name of await readdir(directory)) {
    const at = NAME.exec(name)?.groups?.at;
    if (at !== undefined && now - Number(at) >= RETENTION_MS)
      await rm(resolve(directory, name), { force: true }).catch(() => undefined);
  }
}

/**
 * Moves one record aside, and says whether it did. A record another process replaced or removed
 * since it was read, told by its inode, stays: it is not the one that did not read.
 */
export async function setAsidePrivateRecord(input: {
  readonly root: string;
  /** The private state directory, or one under it. */
  readonly directory: string;
  readonly name: string;
  readonly reason: SetAsideReason;
  readonly inode: number;
}): Promise<boolean> {
  const record = posix.join(input.directory, input.name);
  if (!record.startsWith(`${PRIVATE_STATE}/`))
    throw new Error(`private_record_outside: ${record} is not a private state record`);
  const now = Date.now();
  const kept = resolve(input.root, PRIVATE_RECORD_SET_ASIDE_ROOT);
  await mkdir(kept, { recursive: true, mode: 0o700 });
  await prune(kept, now);
  const slug = posix.relative(KNOWLEDGE_STATE, record).replaceAll("/", SEPARATOR);
  const path = resolve(input.root, record);
  try {
    if ((await lstat(path)).ino !== input.inode) return false;
    await rename(path, resolve(kept, `${slug}.${input.reason}.${now}`));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}
