// The paths a lesson kept with `--learned` is about (ADR-0726 decision 1): the files of the commit
// the command names, or the paths the agent gives with `--learned-path`. A given path that is a
// directory in the checkout is written as one, with a trailing slash, so the subject Lervo names
// from it is that directory and not its parent (pli_9d9575ab). A lesson is delivered only at its
// paths, so each is kept in the form delivery matches, and a path that is neither here nor in the
// named commit is refused (pli_86f36fb3).
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { lessonPaths } from "@lervo/repository-knowledge";

import { lessonPathForm } from "./lesson-path-form.js";

const run = promisify(execFile);

/** The files a commit changed, from Git; none when it cannot be read. */
export async function commitFiles(repositoryRoot: string, commit: string): Promise<string[]> {
  return run("git", ["show", "--name-only", "-z", "--pretty=format:", commit], {
    cwd: repositoryRoot,
    timeout: 5_000,
  }).then(
    ({ stdout }) => stdout.split("\0").filter((path) => path.trim() !== ""),
    () => [],
  );
}

/** The code of a refusal for a `--learned-path` nothing is at. */
export const LEARNED_PATH_MISSING = "work_learned_path_missing";
/** The code of a refusal for a `--learned-path` that could not be looked up. */
export const LEARNED_PATH_UNREADABLE = "work_learned_path_unreadable";

/** The code of a refusal for a `--learned-path` outside the repository. */
export const LEARNED_PATH_OUTSIDE = "work_learned_path_outside";
/** The code of a refusal for a `--learned-path` that is the whole repository. */
export const LEARNED_PATH_WHOLE = "work_learned_path_whole_repository";

/** A lesson's paths, or why one that was given cannot be a path of it. */
export type LearnedPaths =
  { readonly paths: string[] } | { readonly refusal: string; readonly code: string };

/** What is at a path: `missing` only when nothing is there, and why when that is not known. */
type Found = "directory" | "file" | "missing" | { readonly unreadable: string };

/** The code Node or Git failed with, as words. */
const failureCode = (error: unknown): string =>
  String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");

/** The marks `knowledgeGlobMatch` reads as wildcards; every other path is matched as it stands. */
const isGlob = (path: string): boolean => /[*?]/u.test(path);

async function inCheckout(repositoryRoot: string, path: string): Promise<Found> {
  try {
    return (await stat(join(repositoryRoot, path))).isDirectory() ? "directory" : "file";
  } catch (error) {
    const code = failureCode(error);
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : { unreadable: code };
  }
}

/** What the commit has at `path`, for work whose commit is not checked out here. */
async function inCommit(repositoryRoot: string, commit: string, path: string): Promise<Found> {
  const name = path.replace(/\/+$/u, "");
  try {
    const { stdout } = await run(
      "git",
      ["--literal-pathspecs", "ls-tree", "--full-tree", commit, "--", name],
      { cwd: repositoryRoot, timeout: 5_000 },
    );
    if (stdout.trim() === "") return "missing";
    return /^\d+ tree /u.test(stdout) ? "directory" : "file";
  } catch (error) {
    return { unreadable: `git ls-tree: ${failureCode(error)}` };
  }
}

/** Why a path has no form delivery could match. */
const NO_FORM = {
  outside: (path: string) => ({
    code: LEARNED_PATH_OUTSIDE,
    refusal: `--learned-path ${path} is outside this repository, where no lesson is delivered. Give a path inside it, or give no path and name the lesson with --learned-new-subject <name>.`,
  }),
  whole: (path: string) => ({
    code: LEARNED_PATH_WHOLE,
    refusal: `--learned-path ${path} is the whole repository, which is no place to deliver a lesson at. Give the folders or files it is about, or give no path and name the lesson with --learned-new-subject <name>.`,
  }),
} as const;

/**
 * Given paths in the form delivery matches, a directory with a trailing slash. A path the checkout
 * lacks is looked for in the named commit; one that is in neither would keep a lesson no read or
 * write ever brings, so it is refused.
 */
export async function givenPaths(
  repositoryRoot: string,
  paths: readonly string[],
  commit: string | null,
): Promise<LearnedPaths> {
  const formed: string[] = [];
  for (const given of paths) {
    const form = await lessonPathForm(repositoryRoot, given);
    if ("not" in form) return NO_FORM[form.not](given);
    formed.push(form.path);
  }
  const found = await Promise.all(
    formed.map(async (path): Promise<readonly [string, Found]> => {
      if (isGlob(path)) return [path, "file"];
      const here = await inCheckout(repositoryRoot, path);
      return [
        path,
        here === "missing" && commit !== null ? await inCommit(repositoryRoot, commit, path) : here,
      ];
    }),
  );
  for (const [path, at] of found)
    if (typeof at === "object")
      return {
        code: LEARNED_PATH_UNREADABLE,
        refusal: `--learned-path ${path} could not be looked up (${at.unreadable}).`,
      };
  const missing = found.filter(([, at]) => at === "missing").map(([path]) => path);
  if (missing.length > 0)
    return {
      code: LEARNED_PATH_MISSING,
      refusal: `nothing is at --learned-path ${missing.join(", ")} in this checkout${commit === null ? "" : " or the commit"}, so the lesson would never be delivered there. Give a path that exists or a glob such as "apps/cli/src/work*.ts", or give no path and name the lesson with --learned-new-subject <name>.`,
    };
  return {
    paths: found.map(([path, at]) =>
      isGlob(path) ? path : `${path.replace(/\/$/u, "")}${at === "directory" ? "/" : ""}`,
    ),
  };
}

/** The paths of a lesson: those given, else the named commit's files, within the entry's bound. */
export async function learnedPaths(request: {
  readonly repositoryRoot: string;
  readonly paths: readonly string[];
  readonly commit: string | null;
}): Promise<LearnedPaths> {
  if (request.paths.length === 0 && request.commit !== null)
    return { paths: lessonPaths(await commitFiles(request.repositoryRoot, request.commit)) };
  const given = await givenPaths(request.repositoryRoot, request.paths, request.commit);
  return "refusal" in given ? given : { paths: lessonPaths(given.paths) };
}
