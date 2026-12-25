// What Lervo took back from each launch-record file it set aside, and what it could not (ADR-0869):
// host-local, owner-only notes beside the records, written once when the file is set aside. A report
// reads them instead of the kept files, so its cost does not grow with what those hold.
import { basename, dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { setAsideFiles } from "./hosted-launch-set-aside.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** The conversations one note names as maybe lost; `maybeLost` counts them all. */
export const NAMED_LOST_CONVERSATIONS = 10;
const MAX_FILE_BYTES = 256 * 1024;

export interface HostedLaunchRestore {
  /** Open conversations whose record still read, so they stayed in the list. */
  readonly restored: number;
  /** Conversations the file names whose record did not read. */
  readonly maybeLost: number;
  readonly named: readonly { readonly workspaceId: string; readonly title: string | null }[];
  /** Whether records may be gone that nothing in the file names any longer. */
  readonly mayMissMore: boolean;
}

/** A kept file with its note; null when there is none that reads. */
export interface SetAsideReport {
  readonly path: string;
  readonly at: Date;
  readonly restore: HostedLaunchRestore | null;
}

interface RestoreNotes {
  /** When the owner last saw the reports. */
  readonly acknowledgedAt: string | null;
  readonly notes: readonly (HostedLaunchRestore & { readonly file: string })[];
}

const notesPath = (recordsPath: string) =>
  resolve(dirname(recordsPath), "hosted-launch-restores.json");

function isNote(value: unknown): value is RestoreNotes["notes"][number] {
  const note = value as Partial<RestoreNotes["notes"][number]> | null;
  return (
    typeof note?.file === "string" &&
    Number.isSafeInteger(note.restored) &&
    Number.isSafeInteger(note.maybeLost) &&
    typeof note.mayMissMore === "boolean" &&
    Array.isArray(note.named) &&
    note.named.every(
      (one: { workspaceId?: unknown; title?: unknown } | null) =>
        typeof one?.workspaceId === "string" &&
        (one.title === null || typeof one.title === "string"),
    )
  );
}

/** The notes. Those that do not read are as good as none: their files then report as unknown. */
async function readNotes(recordsPath: string): Promise<RestoreNotes> {
  const file = await readPrivateJsonFile(notesPath(recordsPath), MAX_FILE_BYTES);
  const { acknowledgedAt, notes } = (file.status === "read" ? (file.value ?? {}) : {}) as {
    acknowledgedAt?: unknown;
    notes?: unknown;
  };
  return {
    acknowledgedAt: typeof acknowledgedAt === "string" ? acknowledgedAt : null,
    notes: Array.isArray(notes) ? notes.filter(isNote) : [],
  };
}

/**
 * Notes what came back from the file kept at `keptPath`. The caller holds the records' lock. A note
 * that cannot be written never fails the launch: its file then reports as unknown. A note leaves
 * with its file, so the bound on the files bounds the notes, whichever file is dropped first.
 */
export async function noteHostedLaunchRestore(
  recordsPath: string,
  keptPath: string,
  restore: HostedLaunchRestore,
): Promise<void> {
  try {
    const file = basename(keptPath);
    const kept = new Set((await setAsideFiles(recordsPath)).map(({ path }) => basename(path)));
    const { acknowledgedAt, notes } = await readNotes(recordsPath);
    await writePrivateJsonFile(notesPath(recordsPath), {
      schemaVersion: 1,
      acknowledgedAt,
      notes: [
        ...notes.filter((note) => note.file !== file && kept.has(note.file)),
        { file, ...restore },
      ],
    });
  } catch {
    // The records are already written, and a kept file without a note says that it is unknown.
  }
}

/** The kept files the owner has not seen a report of, oldest first. */
export async function unseenSetAsideReports(recordsPath: string): Promise<SetAsideReport[]> {
  const files = await setAsideFiles(recordsPath);
  if (files.length === 0) return [];
  const { acknowledgedAt, notes } = await readNotes(recordsPath);
  const seen = acknowledgedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(acknowledgedAt);
  return files
    .filter(({ at }) => !(at.getTime() <= seen))
    .map(({ path, at }) => {
      const note = notes.find(({ file }) => file === basename(path));
      if (note === undefined) return { path, at, restore: null };
      const { restored, maybeLost, named, mayMissMore } = note;
      return { path, at, restore: { restored, maybeLost, named, mayMissMore } };
    });
}

/** Marks every report so far seen. The kept files stay, within their bound. */
export async function acknowledgeSetAsideReports(
  recordsPath: string,
  now: Date = new Date(),
): Promise<"acknowledged" | "absent"> {
  if ((await unseenSetAsideReports(recordsPath)).length === 0) return "absent";
  await withPrivateFileLock(recordsPath, async () => {
    const { notes } = await readNotes(recordsPath);
    await writePrivateJsonFile(notesPath(recordsPath), {
      schemaVersion: 1,
      acknowledgedAt: now.toISOString(),
      notes,
    });
  });
  return "acknowledged";
}
