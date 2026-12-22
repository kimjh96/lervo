// The paths a lesson kept with `--learned` is about (ADR-0726 decision 1): the files of the commit
// the command names, or the paths the agent gives with `--learned-path`. A given path that is a
// directory in the checkout is written as one, with a trailing slash, so the subject Lervo names
// from it is that directory and not its parent (pli_9d9575ab).
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { AGENT_MEMORY_LIST_LIMIT } from "@lervo/repository-knowledge";

const run = promisify(execFile);

/** The files a commit changed, from Git; none when it cannot be read. */
export async function commitFiles(repositoryRoot: string, commit: string): Promise<string[]> {
  return run("git", ["show", "--name-only", "--pretty=format:", commit], {
    cwd: repositoryRoot,
    timeout: 5_000,
  }).then(
    ({ stdout }) => stdout.split("\n").filter((line) => line.trim() !== ""),
    () => [],
  );
}

/**
 * Given paths, each a directory written with a trailing slash when the checkout has a directory
 * there. A file, and a path the checkout lacks, such as a glob, stay as given.
 */
export async function givenPaths(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<string[]> {
  return Promise.all(
    paths.map(async (path) => {
      if (path.endsWith("/")) return path;
      const directory = await stat(join(repositoryRoot, path)).then(
        (found) => found.isDirectory(),
        () => false,
      );
      return directory ? `${path}/` : path;
    }),
  );
}

/** Paths a lesson is about, at most the entry's bound: a larger change names its directories. */
export function lessonPaths(paths: readonly string[]): string[] {
  let named = [...new Set(paths)];
  while (named.length > AGENT_MEMORY_LIST_LIMIT) {
    const up = [
      ...new Set(
        named.map((path) => {
          const parts = path.replace(/\/+$/u, "").split("/");
          return parts.length <= 1 ? "./" : `${parts.slice(0, -1).join("/")}/`;
        }),
      ),
    ];
    if (up.length === named.length && up.every((path, at) => path === named[at])) break;
    named = up;
  }
  return named.slice(0, AGENT_MEMORY_LIST_LIMIT);
}

/** The paths of a lesson: those given, else the named commit's files, within the entry's bound. */
export async function learnedPaths(request: {
  readonly repositoryRoot: string;
  readonly paths: readonly string[];
  readonly commit: string | null;
}): Promise<string[]> {
  return lessonPaths(
    request.paths.length > 0 || request.commit === null
      ? await givenPaths(request.repositoryRoot, request.paths)
      : await commitFiles(request.repositoryRoot, request.commit),
  );
}
