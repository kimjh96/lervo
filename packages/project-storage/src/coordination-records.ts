import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { chmod, lstat, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { resolveRepositoryCoordinationHome } from "./coordination-home.js";
import { listedRecordContents } from "./coordination-records-listing.js";
import { readSettledRecordIds, writeSettledRecordIds } from "./coordination-settled-records.js";
import {
  ProjectStorageError,
  type RepositoryCoordinationCollection,
  type RepositoryCoordinationHome,
  type RepositoryCoordinationRecord,
} from "./types.js";

const RECORD_ID = /^[a-z][a-z0-9]{1,7}_[A-Za-z0-9_-]{8,128}$/u;
const HASH = /^sha256:[a-f0-9]{64}$/u;
const MAXIMUM_RECORD_BYTES = 4 * 1024 * 1024;

function digest(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

function targetDirectory(
  home: RepositoryCoordinationHome,
  collection: RepositoryCoordinationCollection,
): string {
  return home[collection];
}

function targetPath(
  home: RepositoryCoordinationHome,
  collection: RepositoryCoordinationCollection,
  recordId: string,
): string {
  if (!RECORD_ID.test(recordId))
    throw new ProjectStorageError(
      "coordination_home_invalid",
      "The repository coordination record ID is invalid.",
    );
  return resolve(targetDirectory(home, collection), `${recordId}.json`);
}

/** The checked status of a record file, or null when it is gone; an unsafe file is refused. */
async function inspectRecordFile(path: string): Promise<BigIntStats | null> {
  let info: BigIntStats;
  try {
    info = await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.size > BigInt(MAXIMUM_RECORD_BYTES) ||
    (process.platform !== "win32" && (info.mode & 0o077n) !== 0n)
  )
    throw new ProjectStorageError(
      "coordination_home_invalid",
      "A repository coordination record is unsafe.",
    );
  return info;
}

async function readContent(path: string): Promise<string | null> {
  return (await inspectRecordFile(path)) === null ? null : readFile(path, "utf8");
}

async function acquireLock(home: RepositoryCoordinationHome, lockName: string) {
  const path = resolve(home.locks, `${lockName}.lock`);
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(
      `${JSON.stringify({ schemaVersion: 1, processId: process.pid, createdAt: new Date().toISOString() })}\n`,
    );
    await handle.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new ProjectStorageError(
        "coordination_busy",
        "Another repository coordination transition is in progress.",
        { cause: error },
      );
    throw error;
  }
  return async () => {
    await handle.close();
    await rm(path, { force: true });
  };
}

/** Writes the content beside `path`, durable but not visible under it, and gives the file's path. */
async function stage(path: string, content: string): Promise<string> {
  const temporary = resolve(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (process.platform !== "win32") await chmod(temporary, 0o600);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return temporary;
}

async function publish(temporary: string, path: string): Promise<void> {
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function atomicWrite(path: string, content: string): Promise<void> {
  await publish(await stage(path, content), path);
}

function recordOf<T>(content: string, contentHash: string): RepositoryCoordinationRecord<T> {
  try {
    return { value: JSON.parse(content) as T, contentHash };
  } catch (error) {
    throw new ProjectStorageError(
      "coordination_home_invalid",
      "A repository coordination record contains invalid JSON.",
      { cause: error },
    );
  }
}

export class RepositoryCoordinationRecords {
  private constructor(readonly home: RepositoryCoordinationHome) {}

  static async open(repositoryRoot: string): Promise<RepositoryCoordinationRecords> {
    return new RepositoryCoordinationRecords(
      await resolveRepositoryCoordinationHome(repositoryRoot),
    );
  }

  async read<T>(
    collection: RepositoryCoordinationCollection,
    recordId: string,
  ): Promise<RepositoryCoordinationRecord<T> | null> {
    const content = await readContent(targetPath(this.home, collection, recordId));
    return content === null ? null : recordOf<T>(content, digest(content));
  }

  async write<T>(input: {
    collection: RepositoryCoordinationCollection;
    recordId: string;
    value: T;
    expectedContentHash: string | null;
  }): Promise<RepositoryCoordinationRecord<T>> {
    if (input.expectedContentHash !== null && !HASH.test(input.expectedContentHash))
      throw new ProjectStorageError(
        "coordination_state_conflict",
        "The expected repository coordination content hash is invalid.",
      );
    const path = targetPath(this.home, input.collection, input.recordId);
    const release = await acquireLock(this.home, `${input.collection}-${input.recordId}`);
    try {
      const current = await readContent(path);
      const currentHash = current === null ? null : digest(current);
      if (currentHash !== input.expectedContentHash)
        throw new ProjectStorageError(
          "coordination_state_conflict",
          "The repository coordination record changed before apply.",
        );
      const content = `${JSON.stringify(input.value, null, 2)}\n`;
      if (Buffer.byteLength(content) > MAXIMUM_RECORD_BYTES)
        throw new ProjectStorageError(
          "coordination_home_invalid",
          "The repository coordination record exceeds the size limit.",
        );
      await atomicWrite(path, content);
      return { value: structuredClone(input.value), contentHash: digest(content) };
    } finally {
      await release();
    }
  }

  /**
   * Writes a record's next state and its event. The record becomes visible last and is never put
   * back: a reader that finds a state finds a transition that happened, so a listing may keep a
   * final state for good (`listUnsettled`). A transition that fails leaves the record as it was.
   * A process that dies between the two leaves its event and its lock file: nothing takes a dead
   * process's lock over, so each later transition of the record answers `coordination_busy` until
   * the file is removed. Then only a transition with the same event, byte for byte, goes on; a
   * retry that writes a new time into its event answers `coordination_state_conflict`.
   */
  async writeTransition<T, E>(input: {
    collection: Exclude<RepositoryCoordinationCollection, "events">;
    recordId: string;
    value: T;
    expectedContentHash: string | null;
    eventId: string;
    event: E;
  }): Promise<RepositoryCoordinationRecord<T>> {
    const path = targetPath(this.home, input.collection, input.recordId);
    const eventPath = targetPath(this.home, "events", input.eventId);
    const release = await acquireLock(this.home, `${input.collection}-${input.recordId}`);
    try {
      const [current, existingEvent] = await Promise.all([
        readContent(path),
        readContent(eventPath),
      ]);
      const currentHash = current === null ? null : digest(current);
      const content = `${JSON.stringify(input.value, null, 2)}\n`;
      const eventContent = `${JSON.stringify(input.event, null, 2)}\n`;
      if (
        currentHash !== input.expectedContentHash ||
        (existingEvent !== null && existingEvent !== eventContent)
      )
        throw new ProjectStorageError(
          "coordination_state_conflict",
          "The repository coordination transition changed before apply.",
        );
      if (
        Buffer.byteLength(content) > MAXIMUM_RECORD_BYTES ||
        Buffer.byteLength(eventContent) > MAXIMUM_RECORD_BYTES
      )
        throw new ProjectStorageError(
          "coordination_home_invalid",
          "The repository coordination transition exceeds the size limit.",
        );
      const staged = await stage(path, content);
      try {
        await atomicWrite(eventPath, eventContent);
      } catch (error) {
        await rm(staged, { force: true });
        throw error;
      }
      try {
        await publish(staged, path);
      } catch (error) {
        await rm(eventPath, { force: true });
        throw error;
      }
      return { value: structuredClone(input.value), contentHash: digest(content) };
    } finally {
      await release();
    }
  }

  async remove(input: {
    collection: Exclude<RepositoryCoordinationCollection, "events">;
    recordId: string;
    expectedContentHash: string;
  }): Promise<boolean> {
    if (!HASH.test(input.expectedContentHash))
      throw new ProjectStorageError(
        "coordination_state_conflict",
        "The expected repository coordination content hash is invalid.",
      );
    const path = targetPath(this.home, input.collection, input.recordId);
    const release = await acquireLock(this.home, `${input.collection}-${input.recordId}`);
    try {
      const current = await readContent(path);
      if (current === null) return false;
      if (digest(current) !== input.expectedContentHash)
        throw new ProjectStorageError(
          "coordination_state_conflict",
          "The repository coordination record changed before removal.",
        );
      await rm(path);
      return true;
    } finally {
      await release();
    }
  }

  async list<T>(
    collection: RepositoryCoordinationCollection,
  ): Promise<RepositoryCoordinationRecord<T>[]> {
    return (await this.recordsOf<T>(collection, await this.recordIds(collection), "all")).map(
      ({ record }) => record,
    );
  }

  /**
   * Each record of the collection on its own: those that read, and the IDs of those that do not,
   * such as a file cut short or one with an unsafe mode. For a caller that can go on without one
   * record and names it; `list` refuses the whole collection instead.
   */
  async listReadable<T>(collection: RepositoryCoordinationCollection): Promise<{
    records: { recordId: string; record: RepositoryCoordinationRecord<T> }[];
    unreadable: string[];
  }> {
    const recordIds = await this.recordIds(collection);
    try {
      return { records: await this.recordsOf<T>(collection, recordIds, "all"), unreadable: [] };
    } catch {
      // One of them does not read. Reading each alone finds which.
    }
    const records: { recordId: string; record: RepositoryCoordinationRecord<T> }[] = [];
    const unreadable: string[] = [];
    for (const recordId of recordIds) {
      try {
        const record = await this.read<T>(collection, recordId);
        if (record !== null) records.push({ recordId, record });
      } catch {
        unreadable.push(recordId);
      }
    }
    return { records, unreadable };
  }

  /**
   * The records for which `settled` does not hold. `settled` must name a final state: a record it
   * holds for never changes again, so later listings skip it by its ID without reading its file,
   * and their cost follows the open records instead of every record ever kept.
   */
  async listUnsettled<T>(
    collection: RepositoryCoordinationCollection,
    settled: (value: T) => boolean,
  ): Promise<RepositoryCoordinationRecord<T>[]> {
    const directory = targetDirectory(this.home, collection);
    const known = await readSettledRecordIds(directory);
    const recordIds = await this.recordIds(collection);
    const unread = recordIds.filter((recordId) => !known.has(recordId));
    const records = await this.recordsOf<T>(collection, unread, "unsettled");
    const newlySettled = records.filter(({ record }) => settled(record.value));
    const stillSettled = recordIds.filter((recordId) => known.has(recordId));
    // An ID whose record is gone leaves the set, so a record written under it later is read.
    if (newlySettled.length > 0 || stillSettled.length < known.size)
      await writeSettledRecordIds(directory, [
        ...stillSettled,
        ...newlySettled.map(({ recordId }) => recordId),
      ]);
    return records.filter((item) => !newlySettled.includes(item)).map(({ record }) => record);
  }

  private async recordIds(collection: RepositoryCoordinationCollection): Promise<string[]> {
    return (await readdir(targetDirectory(this.home, collection)))
      .filter((name) => RECORD_ID.test(name.slice(0, -5)) && name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .sort();
  }

  private async recordsOf<T>(
    collection: RepositoryCoordinationCollection,
    recordIds: readonly string[],
    listing: "all" | "unsettled",
  ): Promise<{ recordId: string; record: RepositoryCoordinationRecord<T> }[]> {
    const directory = targetDirectory(this.home, collection);
    const listed = await listedRecordContents(
      { directory, listing },
      recordIds,
      async (recordId) => {
        const path = targetPath(this.home, collection, recordId);
        const info = await inspectRecordFile(path);
        if (info === null) return null;
        return {
          version: `${info.dev}:${info.ino}:${info.size}:${info.mode}:${info.mtimeNs}:${info.ctimeNs}`,
          changedAtNs: info.mtimeNs > info.ctimeNs ? info.mtimeNs : info.ctimeNs,
          read: async () => {
            const content = await readFile(path, "utf8");
            return { content, contentHash: digest(content) };
          },
        };
      },
    );
    // Each call parses its own values, so a caller that changes one never changes a kept listing.
    return listed.map(({ recordId, content, contentHash }) => ({
      recordId,
      record: recordOf<T>(content, contentHash),
    }));
  }
}
