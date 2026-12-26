import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { setAsidePrivateRecord, type SetAsideReason } from "./private-record-set-aside.js";

/**
 * Private files of owner-turn capture (ADR-0467): 0600 records in 0700 directories under the
 * repository root, written atomically and read within a size bound. A symbolic link or other
 * non-directory on the path fails instead of being followed.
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

async function ensureDirectory(root: string, relative: string): Promise<string> {
  let directory = resolve(root);
  for (const part of relative.split("/")) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const observed = await lstat(directory);
    if (!observed.isDirectory() || observed.isSymbolicLink())
      throw new Error("The instruction capture state directory is invalid.");
  }
  return directory;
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
  const base = await ensureDirectory(root, directory);
  const temporary = resolve(base, `.capture-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, resolve(base, name));
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** Looks at a record another process replaces while it is read, before giving up. */
const LOOKS = 5;

const absent = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

type Look =
  | { readonly state: "absent" }
  | { readonly state: "read"; readonly value: unknown }
  | { readonly state: "unreadable"; readonly reason: SetAsideReason; readonly inode: number };

async function look(
  path: string,
  maximumBytes: number,
  knows: (value: unknown) => boolean,
): Promise<Look> {
  let text: string;
  let inode: number;
  try {
    const observed = await lstat(path);
    inode = observed.ino;
    if (!observed.isFile()) return { state: "unreadable", reason: "file", inode };
    if (observed.size > maximumBytes) return { state: "unreadable", reason: "size", inode };
    text = await readFile(path, "utf8");
  } catch (error) {
    if (absent(error)) return { state: "absent" };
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
  for (let attempt = 0; attempt < LOOKS; attempt += 1) {
    const seen = await look(resolve(root, directory, name), maximumBytes, knows);
    if (seen.state === "absent") return null;
    if (seen.state === "read") return seen.value;
    const { reason, inode } = seen;
    if (await setAsidePrivateRecord({ root, directory, name, reason, inode })) return null;
  }
  throw new Error(
    `private_record_unsettled: ${directory}/${name} changed at each of ${LOOKS} looks`,
  );
}
