// ADR-1095: the names a session used, latest first: record IDs, commits, pull requests, and files. A
// compaction's summary is written from the one before, so a name it leaves out is gone for the next.
// Lervo therefore keeps them itself and gives them to each compaction. The names are private host
// state beside the session's checkpoint, one bounded file per session, and hold no other word of
// the conversation. This module keeps and gives them; `session-names-capture.ts` reads them from
// the transcript, which the hook runtime never does (ADR-0542).
import { readdir, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { sessionStateDirectory } from "./session-checkpoint.js";

/** More than a compaction is given, so that one used again long after is still known. */
export const SESSION_NAMES_KEPT = 1_000;
/** A longer word is data, such as an encoded file, not a name. */
const NAME_CHARACTERS = 160;
const NAMES_FILE_BYTES = 256 * 1024;
/** Names of a session that compacted no more for this long are removed. */
const NAMES_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** As many digits of an ID or a hash as tell it apart. */
const DIGITS = 8;

const RECORD_ID = /^([a-z]{2,10}_)([0-9a-f]{8,64})$/u;
const HASH = /^(?=.*\d)(?=.*[a-f])[0-9a-f]{8,64}$/u;
const NUMBERED = /^#\d{2,7}$/u;
const EXTENSION = String.raw`\.[A-Za-z]\w{0,5}`;
/** A letter of a script other than Latin, whose words a sentence may join to a name. */
const OTHER_LETTER = String.raw`[^\p{ASCII}\p{Script=Latin}\p{M}]`;
const FILE = new RegExp(String.raw`^(?!\/\/).*[^/]\/[^/]*${EXTENSION}$`, "u");
/** An address from its mark on: it may hold a password or a token, and its path is no file here. */
const ADDRESS = /:\/\/\S*/gu;
/** Where a file's extension meets a letter of another script, the sentence goes on. */
const EXTENSION_END = new RegExp(`(${EXTENSION})(?=${OTHER_LETTER})`, "gu");
/** Letters of another script right before a path that starts in ASCII: text written without spaces. */
const SENTENCE_BEFORE = new RegExp(
  String.raw`^[^/]*${OTHER_LETTER}\p{M}*(?=[A-Za-z~]|\.{1,2}\/)`,
  "u",
);

/** Each run is tried once, from its start, so that a long word takes time by its length alone. */
const bare = (word: string) => word.replace(/^-+|(?<![.-])[.-]+$/gu, "");
const asciiWords = (word: string) => word.split(/[^\p{ASCII}]+/u).map(bare);
const isFile = (name: string) => name.length <= NAME_CHARACTERS && FILE.test(name);

/** The names in `text`, in order of appearance. */
export function namesIn(text: string): string[] {
  const names: string[] = [];
  const words = text
    .replace(ADDRESS, " ")
    .replace(EXTENSION_END, "$1 ")
    .split(/[^\p{L}\p{M}\p{N}_.@/#~-]+/u);
  // Only a file's name may hold letters beyond ASCII; any other word ends at them.
  const candidates = words.flatMap((word) => {
    const before = SENTENCE_BEFORE.exec(word)?.[0] ?? "";
    const file = bare(word.slice(before.length));
    return isFile(file) ? [...asciiWords(before), file] : asciiWords(word);
  });
  for (const name of candidates) {
    if (name.length < 3 || name.length > NAME_CHARACTERS) continue;
    const record = RECORD_ID.exec(name);
    if (record !== null) names.push(`${record[1]!}${record[2]!.slice(0, DIGITS)}`);
    else if (HASH.test(name)) names.push(name.slice(0, DIGITS));
    else if (NUMBERED.test(name) || FILE.test(name)) names.push(name);
  }
  return names;
}

/** `earlier`, latest first, after the session used `used`, oldest first; the longest unused go. */
export function withNamesUsed(earlier: readonly string[], used: readonly string[]): string[] {
  return [...new Set([...used.toReversed(), ...earlier])].slice(0, SESSION_NAMES_KEPT);
}

/** The latest of `names` that fit in `characters`, on one line. */
export function namesLine(names: readonly string[], characters: number): string {
  let line = "";
  for (const name of names) {
    const longer = line === "" ? name : `${line}, ${name}`;
    if (longer.length > characters) break;
    line = longer;
  }
  return line;
}

export interface SessionNames {
  readonly schemaVersion: 1;
  /** When the reading that wrote this began: every earlier line of the transcript is counted. */
  readonly at: string;
  /** How far the transcript was read, to the end of a whole line. */
  readonly offset: number;
  readonly names: readonly string[];
}

/** What is kept of a session's names. A damaged file is told apart from none. */
export type SessionNamesReading =
  | { readonly status: "read"; readonly kept: SessionNames }
  | { readonly status: "absent" | "unreadable" };

export function sessionNamesDirectory(environment?: NodeJS.ProcessEnv): string {
  return sessionStateDirectory("session-names", environment);
}

const namesPath = (directory: string, sessionId: string) =>
  resolve(directory, `claude-${sessionId.replace(/[^A-Za-z0-9_-]/gu, "_")}.json`);

export async function readSessionNames(
  sessionId: string,
  directory: string = sessionNamesDirectory(),
): Promise<SessionNamesReading> {
  const read = await readPrivateJsonFile(namesPath(directory, sessionId), NAMES_FILE_BYTES);
  if (read.status === "absent") return { status: "absent" };
  const found = read.status === "read" ? (read.value as Partial<SessionNames> | null) : null;
  return found?.schemaVersion === 1 &&
    typeof found.at === "string" &&
    Number.isSafeInteger(found.offset) &&
    Array.isArray(found.names) &&
    found.names.every((name) => typeof name === "string")
    ? { status: "read", kept: found as SessionNames }
    : { status: "unreadable" };
}

/** Overwrites the session's names, and removes files no session wrote for 30 days. */
export async function writeSessionNames(
  sessionId: string,
  names: SessionNames,
  directory: string = sessionNamesDirectory(),
): Promise<void> {
  await writePrivateJsonFile(namesPath(directory, sessionId), names);
  const now = Date.parse(names.at);
  for (const name of await readdir(directory)) {
    const path = resolve(directory, name);
    const modified = await stat(path).then(
      (found) => found.mtimeMs,
      (error: NodeJS.ErrnoException) => {
        // Another session's writing removed it, or put it in place of its temporary file.
        if (error.code === "ENOENT") return now;
        throw error;
      },
    );
    if (now - modified > NAMES_RETENTION_MS) await rm(path, { force: true });
  }
}
