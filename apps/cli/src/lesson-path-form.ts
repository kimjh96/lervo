// The form a lesson's path is kept in: the one delivery gives the paths of a tool call, so the two
// meet. An agent may write the same place as `./a`, `a//b`, `a/../a`, an absolute path, or, on a
// disk that ignores case, with other letters; kept so, no read or write would ever bring the lesson
// (pli_027a1516).
import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";

import { repositoryPath } from "./terminal-knowledge-trigger.js";

/** What `repositoryPath` calls the checkout itself. */
const WHOLE_REPOSITORY = "./";

/** A path as delivery names it, or why no lesson can be about it. */
export type LessonPathForm = { readonly path: string } | { readonly not: "outside" | "whole" };

/** The name `directory` lists for what is at `name`, or `name` where nothing is or it is listed. */
async function listedName(directory: string, name: string): Promise<string> {
  const names = await readdir(directory).catch(() => [name]);
  if (names.includes(name)) return name;
  const named = await lstat(join(directory, name)).catch(() => null);
  if (named === null) return name;
  for (const listed of names) {
    const found = await lstat(join(directory, listed)).catch(() => null);
    if (found !== null && found.ino === named.ino && found.dev === named.dev) return listed;
  }
  return name;
}

/** A path, or a glob, relative to the checkout as delivery names it. */
export async function lessonPathForm(root: string, given: string): Promise<LessonPathForm> {
  const within = await repositoryPath(root, resolve(root, given));
  if (within === null) return { not: "outside" };
  if (within === WHOLE_REPOSITORY) return { not: "whole" };
  let directory = root;
  const names: string[] = [];
  for (const name of within.replace(/\/$/u, "").split("/")) {
    const listed = await listedName(directory, name);
    names.push(listed);
    directory = join(directory, listed);
  }
  // Where nothing is, as at a glob or a folder still to come, a slash given says it is a folder.
  const folder =
    within.endsWith("/") ||
    (given.endsWith("/") && (await lstat(directory).catch(() => null)) === null);
  return { path: `${names.join("/")}${folder ? "/" : ""}` };
}
