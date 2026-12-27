import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { replacePrivateFile } from "./private-file-replace.js";
import { setAsidePrivateRecord, type SetAsideReason } from "./private-record-set-aside.js";

/**
 * Private files of owner-turn capture (ADR-0467): JSON records written whole
 * (`private-file-replace.ts`) and read within a size bound.
 */
export const INSTRUCTION_CAPTURE_ROOT = ".lervo/state/knowledge/instruction-capture";
/** The bound of a private record, unless its reader and its writer both name another one. */
export const MAXIMUM_PRIVATE_RECORD_BYTES = 64 * 1024;
/**
 * The bound of a record that keeps an entry per owner rule, agent, or memory entry. It grows with
 * the store, so the usual bound would refuse its writes once there are enough of them: about 260
 * rules for the scope attempts (Nari's review of pli_3f687473).
 */
export const MAXIMUM_PER_ITEM_RECORD_BYTES = 16 * 1024 * 1024;

/** Keeps the tail of a UTF-8 string within a byte bound without splitting a code point. */
export function boundedUtf8Tail(value: string, maximumBytes: number): string {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= maximumBytes) return value;
  let start = bytes.byteLength - maximumBytes;
  while (start < bytes.byteLength && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return bytes.subarray(start).toString("utf8");
}

/** A record its reader would refuse for its size is not written, so the one before it stays. */
export class PrivateRecordTooLargeError extends Error {
  readonly code = "private_record_too_large";
  constructor(path: string, bytes: number, maximumBytes: number) {
    super(`private_record_too_large: ${path} would hold ${bytes} bytes, over ${maximumBytes}`);
    this.name = "PrivateRecordTooLargeError";
  }
}

/** Replaces one record; one over `maximumBytes`, the bound its reader names, is refused. */
export async function writePrivate(
  root: string,
  directory: string,
  name: string,
  value: unknown,
  maximumBytes = MAXIMUM_PRIVATE_RECORD_BYTES,
) {
  const text = `${JSON.stringify(value)}\n`;
  const bytes = Buffer.byteLength(text);
  if (bytes > maximumBytes)
    throw new PrivateRecordTooLargeError(`${directory}/${name}`, bytes, maximumBytes);
  await replacePrivateFile(root, directory, name, text);
}

/** Accepts any JSON but `null`, which would read as no record at all. */
export const holdsSomething = (value: unknown): boolean => value !== null;

/** Looks at a record another process replaces while it is read, before giving up. */
const LOOKS = 5;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const absent = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error));
const denied = (error: unknown) => ["EACCES", "EPERM"].includes(codeOf(error));

/** What one look at a private record found; `inode` tells the file that did not read. */
type PrivateRecordLook =
  | { readonly state: "absent" }
  | { readonly state: "read"; readonly value: unknown }
  | {
      readonly state: "unreadable";
      readonly reason: SetAsideReason;
      readonly inode: number;
      /** Why the file did not open; only with the reason `access`. */
      readonly cause?: unknown;
    };

/**
 * Looks at one record and moves nothing, for a reader that only shows it or that decides itself
 * what one that does not read means. Any failure but a missing file or a refused permission is
 * thrown: it says nothing of the record.
 */
export async function inspectPrivate(
  root: string,
  directory: string,
  name: string,
  maximumBytes: number,
  knows: (value: unknown) => boolean,
): Promise<PrivateRecordLook> {
  const path = resolve(root, directory, name);
  let text: string;
  let inode: number;
  try {
    const observed = await lstat(path);
    inode = observed.ino;
    if (!observed.isFile()) return { state: "unreadable", reason: "file", inode };
    if (observed.size > maximumBytes) return { state: "unreadable", reason: "size", inode };
  } catch (error) {
    if (absent(error)) return { state: "absent" };
    throw error;
  }
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (absent(error)) return { state: "absent" };
    if (denied(error)) return { state: "unreadable", reason: "access", inode, cause: error };
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { state: "unreadable", reason: "json", inode };
  }
  return knows(value) ? { state: "read", value } : { state: "unreadable", reason: "shape", inode };
}

async function settle(
  record: { readonly root: string; readonly directory: string; readonly name: string },
  maximumBytes: number,
  knows: (value: unknown) => boolean,
  whenDenied: "throw" | "set_aside",
): Promise<unknown> {
  const { root, directory, name } = record;
  for (let attempt = 0; attempt < LOOKS; attempt += 1) {
    const seen = await inspectPrivate(root, directory, name, maximumBytes, knows);
    if (seen.state === "absent") return null;
    if (seen.state === "read") return seen.value;
    const { reason, inode } = seen;
    if (reason === "access" && whenDenied === "throw") throw seen.cause;
    if (await setAsidePrivateRecord({ root, directory, name, reason, inode })) return null;
  }
  throw new Error(
    `private_record_unsettled: ${directory}/${name} changed at each of ${LOOKS} looks`,
  );
}

/**
 * Reads one record; null when there is none. A record that is there and does not read, being over
 * `maximumBytes`, not JSON, not a file, or JSON that `knows` refuses, is not taken for an absent
 * one: the next write would replace it and lose what it held. It is moved aside whole, where the attention report shows it,
 * and only then reads as null. When it cannot be opened or moved, this throws, so nothing is
 * written over it.
 */
export async function readPrivate(
  root: string,
  directory: string,
  name: string,
  maximumBytes = MAXIMUM_PRIVATE_RECORD_BYTES,
  knows: (value: unknown) => boolean = () => true,
): Promise<unknown> {
  return settle({ root, directory, name }, maximumBytes, knows, "throw");
}

/**
 * `readPrivate` for a record whose reader must go on: one of many in a folder, or one that every
 * cycle of the resident reads before its other work. One that no permission opens is moved aside
 * whole too, instead of failing that reader at every cycle; the move needs no permission to read.
 */
export async function readPrivateGoingOn(
  root: string,
  directory: string,
  name: string,
  maximumBytes: number,
  knows: (value: unknown) => boolean,
): Promise<unknown> {
  return settle({ root, directory, name }, maximumBytes, knows, "set_aside");
}
