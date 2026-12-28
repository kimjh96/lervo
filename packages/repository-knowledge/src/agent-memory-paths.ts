/**
 * The files a lesson is about, read from the words that teach it, and how many an entry holds.
 * Pure: callers list the files.
 */
import {
  AGENT_MEMORY_FILE_LIMIT,
  AGENT_MEMORY_LIST_LIMIT,
  type AgentMemoryEntry,
} from "./agent-memory-entry.js";

/** The files a token names by their whole path or the end of it, such as a file name. */
function filesByEnding(files: readonly string[]): Map<string, string[]> {
  const byEnding = new Map<string, string[]>();
  for (const file of files) {
    const parts = file.split("/");
    for (const from of parts.keys()) {
      const ending = parts.slice(from).join("/");
      const named = byEnding.get(ending);
      if (named === undefined) byEnding.set(ending, [file]);
      else named.push(file);
    }
  }
  return byEnding;
}

/** Where a name in a text is looked for, in this order. */
export interface NameableFiles {
  readonly changed: readonly string[];
  readonly repository: readonly string[];
  /** The files that stand now, for one that was made only after the change, such as by its fix. */
  readonly later?: readonly string[];
}

/**
 * The files the text names by their whole path or the end of it: those of the change first, else
 * the repository's, else a later one. Outside the change a name needs a slash or a dot, since a
 * plain word may only happen to be a file's name, and an end that several files share, such as
 * `index.ts`, names none.
 */
export function namedFiles(text: string, files: NameableFiles): string[] {
  const inChange = filesByEnding(files.changed);
  const inRepository = filesByEnding(files.repository);
  const inLater = filesByEnding(files.later ?? []);
  const outside = (name: string): readonly string[] => {
    const named = /[./]/u.test(name) ? (inRepository.get(name) ?? inLater.get(name) ?? []) : [];
    if (named.includes(name)) return [name];
    return named.length === 1 ? named : [];
  };
  const about = new Set<string>();
  for (const token of text.match(/[\w@./-]+/gu) ?? []) {
    const name = token.replace(/^\.?\/|[./]+$/gu, "");
    for (const file of inChange.get(name) ?? outside(name)) about.add(file);
  }
  return [...about];
}

/**
 * The files a check's output gives as where it failed: each named with a line, as test runners,
 * linters, and stack traces write it. A tool the check only ran is mostly named without one; a
 * script that threw is named with its line, as the place it is.
 */
export function failingPlaces(output: string, repository: readonly string[]): string[] {
  const places = output.match(/[\w@./-]+(?=:\d)/gu) ?? [];
  return namedFiles(places.join("\n"), { changed: [], repository });
}

/**
 * Paths a lesson is about, at most the entry's bound: a larger change names its directories. The
 * repository itself is never one, since no file's delivery would match it: a file or directory at
 * its root stays as it is. When too many of those remain, directories stay before files.
 */
export function lessonPaths(paths: readonly string[]): string[] {
  let named = [...new Set(paths)];
  while (named.length > AGENT_MEMORY_LIST_LIMIT) {
    const up = [
      ...new Set(
        named.map((path) => {
          const parts = path.replace(/\/+$/u, "").split("/");
          return parts.length <= 1 ? path : `${parts.slice(0, -1).join("/")}/`;
        }),
      ),
    ];
    if (up.length === named.length && up.every((path, at) => path === named[at])) break;
    named = up;
  }
  if (named.length <= AGENT_MEMORY_LIST_LIMIT) return named;
  const isDirectory = (path: string) => path.endsWith("/");
  return [...named.filter(isDirectory), ...named.filter((path) => !isDirectory(path))].slice(
    0,
    AGENT_MEMORY_LIST_LIMIT,
  );
}

/**
 * The scope of a lesson about `files`: `lessonPaths` of them, and the files themselves when those
 * paths had to name folders. A folder alone would bring the lesson to every file beside its own.
 */
export function lessonScope(
  files: readonly string[],
): Pick<AgentMemoryEntry["scope"], "paths" | "files"> {
  const exact = [...new Set(files)];
  const paths = lessonPaths(exact);
  return exact.length > AGENT_MEMORY_LIST_LIMIT && exact.length <= AGENT_MEMORY_FILE_LIMIT
    ? { paths, files: exact }
    : { paths };
}
