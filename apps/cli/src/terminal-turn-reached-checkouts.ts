// The checkouts a turn reached, noted by the pre-tool hook as each call is let run. A turn can work
// in another checkout and end where it began, which neither its prompt's snapshot nor its Stop's
// working directory shows. The notes say when the turn first reached a checkout and which files its
// editing tools named there; whether anything changed is Git's to tell when the turn ends.
import { constants } from "node:fs";
import { lstat, open, opendir, realpath, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { terminalIntegrationDirectory } from "./terminal-integration-directory.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import { enclosingRepositoryRoot } from "./terminal-repository-root.js";
import { resolveTerminalRoots } from "./terminal-roots.js";

/**
 * One session's notes stop naming written files here, about 10,000 of them. A checkout is still
 * noted, so a change past it reads as one of unknown authorship and never as none.
 */
const MAXIMUM_NOTES_BYTES = 1024 * 1024;
/** Notes untouched for this long are deleted; no turn is settled after it. */
const NOTES_RETENTION_MS = 24 * 60 * 60 * 1000;
const NOTES = /^ses_[a-f0-9]{64}(?:\.ended)?\.jsonl$/u;

/** One line: the turn reached `checkout` at `at`, to write `written` there when an editing tool names it. */
interface ReachedNote {
  at: string;
  checkout: string;
  written?: string;
}

/** A checkout the turn reached. */
export interface ReachedCheckout {
  root: string;
  /** When the turn's first call reached it; what changed there before is not the turn's. */
  since: Date;
  /** Repository-relative paths the turn's editing tools named. */
  written: ReadonlySet<string>;
}

const notesName = (providerSessionDigest: string) =>
  `ses_${providerSessionDigest.slice("sha256:".length)}.jsonl`;
/** The files of a session: its running turn's notes, then those of the turn before. */
const NOTES_FILES = [
  notesName,
  (providerSessionDigest: string) =>
    notesName(providerSessionDigest).replace(/\.jsonl$/u, ".ended.jsonl"),
];

function isNote(value: unknown): value is ReachedNote {
  if (value === null || typeof value !== "object") return false;
  const { at, checkout, written } = value as Record<string, unknown>;
  return (
    typeof at === "string" &&
    Number.isFinite(Date.parse(at)) &&
    typeof checkout === "string" &&
    isAbsolute(checkout) &&
    (written === undefined || typeof written === "string")
  );
}

/** What a note says apart from its time, by which a repeated one is recognized. */
const noteKey = ({ checkout, written }: Omit<ReachedNote, "at">) => `${checkout}\0${written ?? ""}`;

/** One file of notes as it was read. */
interface NotesFile {
  /** The notes that could be read, in order. */
  notes: ReachedNote[];
  /** A line is not a note, so the file may have named a checkout that `notes` does not. */
  damaged: boolean;
  /** The last line has no end, so what is appended next must not continue it. */
  lineOpen: boolean;
}

/** Reads one file of notes; an absent one holds none. */
async function readNotes(path: string): Promise<NotesFile> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  const file: NotesFile = { notes: [], damaged: false, lineOpen: false };
  if (handle === null) return file;
  try {
    const text = await handle.readFile("utf8");
    file.lineOpen = text !== "" && !text.endsWith("\n");
    for (const line of text.split("\n")) {
      if (line === "") continue;
      const note = parsedNote(line);
      if (note === null) file.damaged = true;
      else file.notes.push(note);
    }
    return file;
  } finally {
    await handle.close();
  }
}

function parsedNote(line: string): ReachedNote | null {
  try {
    const note: unknown = JSON.parse(line);
    return isNote(note) ? note : null;
  } catch {
    return null;
  }
}

/** The project at or above `path`, asked once for each directory of a call. */
type RootOf = (path: string) => Promise<string | null>;

/**
 * What the calls reach, by checkout: the files an editing tool names, or none for a call that may
 * write. A plain read reaches nothing. A call runs in its working directory, whatever it names.
 */
async function reachedByCalls(
  calls: readonly TerminalKnowledgeCall[] | "unclassified",
  workingRoot: string,
  rootOf: RootOf,
): Promise<Map<string, Set<string>>> {
  const reached = new Map<string, Set<string>>();
  const at = (root: string) => {
    const written = reached.get(root) ?? new Set<string>();
    reached.set(root, written);
    return written;
  };
  if (calls === "unclassified") {
    at(workingRoot);
    return reached;
  }
  for (const call of calls) {
    if (call.kind !== "write" && call.kind !== "action") continue;
    at(workingRoot);
    if (call.kind === "action") {
      const root = call.directory === undefined ? null : await rootOf(call.directory);
      if (root !== null) at(root);
      continue;
    }
    for (const path of call.paths) {
      // A written file is in its directory's project; a path only named may be a checkout itself.
      const root = await rootOf(call.possible === true ? path : dirname(path));
      if (root === null) continue;
      const written = at(root);
      if (call.possible !== true) written.add(relative(root, path).split(sep).join("/"));
    }
  }
  return reached;
}

/**
 * Notes the checkouts of this repository that a call about to run reaches. It never fails: a note
 * that cannot be written leaves the call's answer as it is.
 */
export async function noteReachedCheckouts(input: {
  provider: TerminalIntegrationProvider;
  providerSessionId: string;
  workingDirectory: string;
  calls: readonly TerminalKnowledgeCall[] | "unclassified";
  now: Date;
}): Promise<void> {
  try {
    const roots = await resolveTerminalRoots(input.workingDirectory);
    const found = new Map<string, Promise<string | null>>();
    const reached = await reachedByCalls(input.calls, roots.executionRoot, (named) => {
      const root = found.get(named) ?? enclosingRepositoryRoot(named).catch(() => null);
      found.set(named, root);
      return root;
    });
    if (reached.size === 0) return;
    const directory = await terminalIntegrationDirectory(roots.evidenceRoot, "turn-reached", true);
    const digest = terminalProviderSessionDigest(input.provider, input.providerSessionId);
    const path = resolve(directory, notesName(digest));
    const file = await readNotes(path);
    const known = new Set(file.notes.map(noteKey));
    const evidence = await realpath(roots.evidenceRoot);
    const notes: Omit<ReachedNote, "at">[] = [];
    for (const [root, written] of reached) {
      const checkout = await realpath(root);
      if (!known.has(noteKey({ checkout }))) {
        // A checkout of another repository keeps its own evidence, so its changes are not told here.
        const own = await resolveTerminalRoots(root);
        if ((await realpath(own.evidenceRoot)) !== evidence) continue;
        notes.push({ checkout });
      }
      for (const path of written) notes.push({ checkout, written: path });
    }
    await appendNotes(
      path,
      notes.filter((note) => !known.has(noteKey(note))),
      { now: input.now, lineOpen: file.lineOpen },
    );
  } catch {
    // Host-private observation must never change a tool call's answer.
  }
}

async function appendNotes(
  path: string,
  notes: readonly Omit<ReachedNote, "at">[],
  { now, lineOpen }: { now: Date; lineOpen: boolean },
): Promise<void> {
  if (notes.length === 0) return;
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    let room = MAXIMUM_NOTES_BYTES - (await handle.stat()).size;
    const lines = notes.flatMap((note) => {
      const line = `${JSON.stringify({ at: now.toISOString(), ...note })}\n`;
      if (note.written !== undefined && Buffer.byteLength(line) > room) return [];
      room -= Buffer.byteLength(line);
      return [line];
    });
    // One write, so calls that run side by side append whole lines.
    if (lines.length > 0) await handle.write(`${lineOpen ? "\n" : ""}${lines.join("")}`);
  } finally {
    await handle.close();
  }
}

/**
 * The checkouts the session's turn reached between its start and `until`, apart from `except`,
 * which the turn's snapshot already covers. None when nothing was noted; it throws when the notes
 * are there and any of them cannot be read.
 */
export async function reachedCheckouts(input: {
  evidenceRoot: string;
  providerSessionDigest: string;
  turnStartedAt: Date;
  /** When the next turn started, whose calls may already be noted; absent for the running turn. */
  until?: Date;
  except: readonly string[];
}): Promise<ReachedCheckout[]> {
  const directory = await terminalIntegrationDirectory(
    input.evidenceRoot,
    "turn-reached",
    false,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (directory === null) return [];
  const except = new Set(
    await Promise.all(input.except.map((root) => realpath(root).catch(() => root))),
  );
  const files = await Promise.all(
    NOTES_FILES.map((name) => readNotes(resolve(directory, name(input.providerSessionDigest)))),
  );
  if (files.some(({ damaged }) => damaged)) throw new Error("Damaged reached-checkout notes");
  const notes = files.flatMap((file) => file.notes);
  const reached = new Map<string, { root: string; since: Date; written: Set<string> }>();
  for (const { at, checkout, written } of notes) {
    const since = new Date(at);
    if (since < input.turnStartedAt || except.has(checkout)) continue;
    if (input.until !== undefined && since >= input.until) continue;
    const known = reached.get(checkout) ?? { root: checkout, since, written: new Set() };
    if (since < known.since) known.since = since;
    if (written !== undefined) known.written.add(written);
    reached.set(checkout, known);
  }
  return [...reached.values()];
}

/**
 * Sets the session's notes aside as a prompt starts its next turn, before the prompt is answered,
 * so no call of that turn is taken for one already noted. The ended turn's settlement still reads
 * them. Notes of sessions that never returned are removed.
 */
export async function setReachedCheckoutsAside(
  evidenceRoot: string,
  providerSessionDigest: string,
  now: Date,
): Promise<void> {
  try {
    const directory = await terminalIntegrationDirectory(evidenceRoot, "turn-reached", false);
    const [current, ended] = NOTES_FILES.map((name) =>
      resolve(directory, name(providerSessionDigest)),
    );
    await rename(current!, ended!).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    for await (const entry of await opendir(directory)) {
      if (!NOTES.test(entry.name)) continue;
      const path = resolve(directory, entry.name);
      const stats = await lstat(path).catch(() => null);
      if (stats !== null && now.getTime() - stats.mtimeMs > NOTES_RETENTION_MS)
        await rm(path, { force: true });
    }
  } catch {
    // Without a directory nothing was noted; notes that stay are read by their time.
  }
}
