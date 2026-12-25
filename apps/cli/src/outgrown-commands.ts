// ADR-0956: the commands Lervo ended because of the memory they took, kept in one private file per
// session beside the launch records until the session's agent read why. The core writes a note; the
// session's hooks read the notes and settle them only once their answer is out, so an answer that
// never arrives leaves them for the next one. WorkOffers does not fit: its calls belong to a record
// of work, and one nobody read starts a turn. Every ended command is also in the session host's
// diagnostics log, so a note this file loses, such as with an unreadable file, stays findable.
import { randomUUID } from "node:crypto";
import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** One command Lervo ended, as the session host reported it. */
export interface OutgrownCommand {
  /** The file name of the program that held the most of the memory. */
  readonly program: string;
  /** What the command took with everything it started, and what one command may take. */
  readonly bytes: number;
  readonly limitBytes: number;
  /** False when some of its processes still ran after they were killed. */
  readonly ended: boolean;
  readonly reportedAt: string;
}

export interface OutgrownNote extends OutgrownCommand {
  readonly id: string;
}

interface Kept extends OutgrownNote {
  /** The subagents that read it; the session's own agent still has to. */
  readonly readBy: readonly string[];
}

/** Past this many the oldest goes. */
const MAXIMUM_NOTES = 8;
const MAXIMUM_FILE_BYTES = 64 * 1024;
/** A note this old belongs to work its session left; the next note of any session removes it. */
export const OUTGROWN_NOTE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Where a host's notes of ended commands are kept. */
export function outgrownCommandsDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "outgrown-commands");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function isKept(value: unknown): value is Kept {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    typeof value.program === "string" &&
    Number.isSafeInteger(value.bytes) &&
    Number.isSafeInteger(value.limitBytes) &&
    typeof value.ended === "boolean" &&
    typeof value.reportedAt === "string" &&
    Array.isArray(value.readBy)
  );
}

async function readKept(path: string): Promise<Kept[]> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status !== "read" || !isObject(file.value)) return [];
  const { notes } = file.value;
  return Array.isArray(notes) ? notes.filter(isKept) : [];
}

const writeKept = (path: string, notes: readonly Kept[]) =>
  writePrivateJsonFile(path, { schemaVersion: 1, notes });

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** The notes of each session, for the core and the session's hooks alike. */
export class OutgrownCommands {
  constructor(private readonly directory: string = outgrownCommandsDirectory()) {}

  private fileOf(digest: string): string {
    return resolve(this.directory, `${digest.replace(/[^a-z0-9]/giu, "-")}.json`);
  }

  /** Keeps the command for the session of `digest`. */
  async keep(digest: string, command: OutgrownCommand): Promise<void> {
    await this.removeStale(Date.parse(command.reportedAt));
    const path = this.fileOf(digest);
    await withPrivateFileLock(path, async () => {
      const kept = [...(await readKept(path)), { ...command, id: randomUUID(), readBy: [] }];
      await writeKept(path, kept.slice(-MAXIMUM_NOTES));
    });
  }

  /**
   * The notes `subagentId`, or the session's own agent without one, has not read. With no file it
   * costs one look, and it takes no lock: a write replaces the file whole.
   */
  async unread(digest: string, subagentId?: string): Promise<OutgrownNote[]> {
    const path = this.fileOf(digest);
    if (!(await exists(path))) return [];
    return (await readKept(path))
      .filter(({ readBy }) => subagentId === undefined || !readBy.includes(subagentId))
      .map(({ readBy: _readBy, ...note }) => note);
  }

  /**
   * After the answer that carried them is out. What the session's own agent read is gone; what a
   * subagent read stays for the agent it works for, which may otherwise start the command again.
   */
  async settle(digest: string, ids: readonly string[], subagentId?: string): Promise<void> {
    const path = this.fileOf(digest);
    if (ids.length === 0 || !(await exists(path))) return;
    await withPrivateFileLock(path, async () => {
      const next = (await readKept(path)).flatMap((note): Kept[] => {
        if (!ids.includes(note.id)) return [note];
        return subagentId === undefined ? [] : [{ ...note, readBy: [...note.readBy, subagentId] }];
      });
      if (next.length === 0) await rm(path, { force: true });
      else await writeKept(path, next);
    });
  }

  /** Removes the files of sessions that never ran again. */
  private async removeStale(nowMs: number): Promise<void> {
    for (const name of await readdir(this.directory).catch(() => [] as string[])) {
      const path = resolve(this.directory, name);
      const stat = await lstat(path).catch(() => null);
      if (stat?.isFile() === true && nowMs - stat.mtimeMs > OUTGROWN_NOTE_RETENTION_MS)
        await rm(path, { force: true }).catch(() => undefined);
    }
  }
}
