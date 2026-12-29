import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";

import {
  documentsLeftOutAt,
  documentsNamingFile,
  namingDocuments,
  readGoverningIndex,
  taskCanonOf,
  type GoverningExclusion,
  type GoverningIndex,
  type NamingDocument,
  type TaskCanon,
} from "@lervo/repository-knowledge";

const MAXIMUM_NAMED_PATHS = 32;
const PATH_TOKEN = /\.?[A-Za-z0-9_@-][A-Za-z0-9_.@-]*(?:\/[A-Za-z0-9_.@-]+)*\/?/gu;

/**
 * Repository paths a query sentence names, such as `apps/cli/src/query.ts` or `docs/`. Only paths
 * that exist in this checkout count, so free words never become targets.
 */
export function repositoryPathsNamedIn(root: string, text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(PATH_TOKEN)) {
    if (found.size >= MAXIMUM_NAMED_PATHS) break;
    const token = match[0].replace(/[.,:;]+$/u, "");
    // A bare word names a path only as `word/`, `.dotfile`, or `name.ext`, never as itself.
    if (!/[/.]/u.test(token)) continue;
    const candidate = token.replace(/\/$/u, "");
    if (candidate === "" || isAbsolute(candidate)) continue;
    const relative = normalize(candidate);
    if (relative.startsWith("..") || relative.split(sep).includes("..")) continue;
    if (existsSync(resolve(root, relative))) found.add(relative.split(sep).join("/"));
  }
  return [...found];
}

/**
 * The canon of the target paths, judged from the stored governing index. A missing index still
 * gives the Markdown documents the targets name themselves.
 */
export function governingPreference(root: string, targetPaths: readonly string[]): TaskCanon {
  return taskCanonOf(readGoverningIndex(root, { paths: targetPaths }), targetPaths);
}

/** A file and the current documents that name it, the one to open first in front. */
export interface NamedFile {
  path: string;
  documents: readonly NamingDocument[];
}

/**
 * Finds the documents that name a file in `index`, with the place in each as the checkout at `root`
 * holds it. It reads each document once, however many files it names.
 */
export function namedFileReader(
  root: string,
  index: GoverningIndex,
): (path: string) => NamedFile | null {
  const contents = new Map<string, string | null>();
  const read = (document: string): string | null => {
    const known = contents.get(document);
    if (known !== undefined) return known;
    const content = documentContent(resolve(root, document));
    contents.set(document, content);
    return content;
  };
  return (path) => {
    const documents = documentsNamingFile(index, path);
    return documents.length === 0
      ? null
      : { path, documents: namingDocuments(path, documents, read) };
  };
}

/** The document's text, or null when this checkout has none to read: its name still stands. */
function documentContent(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The documents one reason leaves out of a file's governing documents. */
export interface LeftOutGroup {
  reason: GoverningExclusion;
  count: number;
  /** The first few by name. */
  documents: readonly string[];
}

/** Which current documents name each target file, and which of them do not govern it (ADR-1023). */
export type TargetNaming =
  | {
      status: "read";
      named: readonly NamedFile[];
      unnamed: readonly string[];
      leftOut: readonly { path: string; groups: readonly LeftOutGroup[] }[];
    }
  /** No governing index was read, so which documents name these files is not known. */
  | { status: "unknown"; files: readonly string[] };

/**
 * The current documents that name each target file. A directory is no file one document decides,
 * and a Markdown document governs itself, so neither is a target file here.
 */
function targetNaming(
  root: string,
  index: GoverningIndex | null,
  targetPaths: readonly string[],
): TargetNaming {
  const files = targetPaths.filter((path) => !isMarkdown(path) && isFile(resolve(root, path)));
  if (files.length === 0) return { status: "read", named: [], unnamed: [], leftOut: [] };
  if (index === null) return { status: "unknown", files };
  const namedFile = namedFileReader(root, index);
  const naming = files.map((path) => ({ path, named: namedFile(path) }));
  return {
    status: "read",
    named: naming.flatMap(({ named }) => named ?? []),
    unnamed: naming.filter(({ named }) => named === null).map(({ path }) => path),
    leftOut: files
      .map((path) => ({ path, groups: documentsLeftOutAt(index, path) }))
      .filter(({ groups }) => groups.length > 0),
  };
}

/** What one read of the stored index says of a query's target paths: their canon and its names. */
export function targetGovernance(
  root: string,
  targetPaths: readonly string[],
): { canon: TaskCanon; naming: TargetNaming } {
  const index = readGoverningIndex(root, { paths: targetPaths });
  return { canon: taskCanonOf(index, targetPaths), naming: targetNaming(root, index, targetPaths) };
}

export const isMarkdown = (path: string): boolean => /\.mdx?$/iu.test(path);

/**
 * Whether `path` is a file. A command's words come here as paths, and one the file system refuses,
 * as a name too long or a link to itself, throws even where a missing one does not. It is no file
 * a document can be named for, and must not take the rest of the answer with it.
 */
export function isFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/** Of 489 documents named in time, 21% were opened when they stood alone, 1% beside four or more. */
const MAXIMUM_DOCUMENTS_SHOWN = 2;

const documentAt = ({ path, place }: NamingDocument): string =>
  place === null ? path : `${path}:${place.line}`;

/**
 * One file with the documents to open first, each at the line that names the file, and the rest as
 * a count. `whole` adds how that part of the first document begins.
 */
export function namedFileLine({ path, documents }: NamedFile, form: "whole" | "short"): string {
  const [first, ...others] = documents.slice(0, MAXIMUM_DOCUMENTS_SHOWN);
  const words = form === "whole" && first?.place ? ` says "${first.place.words}"` : "";
  const more = documents.length - MAXIMUM_DOCUMENTS_SHOWN;
  return `- ${path}: ${[`${documentAt(first!)}${words}`, ...others.map(documentAt)].join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}
