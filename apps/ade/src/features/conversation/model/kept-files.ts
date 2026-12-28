// Which files an input card holds, stored beside its words (Lervo ADE sessions, "Files in a
// message"). Only their paths are kept, with what the card shows of them; nothing is copied.
import type { AttachedFile, Drafts } from "../../../ports";
import { baseName } from "./files";

/** Where the record of `key`'s files is stored, beside the card's words. */
export const filesRecord = (key: string) => `${key}\u0000files`;

/** A file known by its path alone, before the shell describes it. */
export const fileAt = (
  path: string,
  size: number | null = null,
  directory = false,
): AttachedFile => ({ path, name: baseName(path), size, directory, exists: true });

/** A folder's mark in the record, where a file has its size. */
const FOLDER = "/";

/** One file as a line of the record: its size, or that it is a folder, then its path. */
const lineOf = ({ path, size, directory }: AttachedFile) =>
  `${directory ? FOLDER : (size ?? "")} ${path}`;

function fileOf(line: string): AttachedFile {
  const size = Number.parseInt(line, 10);
  const path = line.slice(line.indexOf(" ") + 1);
  return fileAt(path, Number.isNaN(size) ? null : size, line.startsWith(FOLDER));
}

/** The files the card held under `key`, as it last showed them. */
export function recordedFiles(drafts: Drafts, key: string): AttachedFile[] {
  const record = drafts.read(filesRecord(key));
  return record === "" ? [] : record.split("\n").map(fileOf);
}

/** Records `files` as those the card holds under `key`, and no others; answers whether that is new. */
export function recordFiles(drafts: Drafts, key: string, files: readonly AttachedFile[]): boolean {
  const record = files.map(lineOf).join("\n");
  if (record === drafts.read(filesRecord(key))) return false;
  drafts.write(filesRecord(key), record);
  return true;
}
