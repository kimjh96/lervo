import { existsSync } from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";

import { taskCanonOf, type TaskCanon } from "@lervo/repository-knowledge";

import { readGoverningIndex } from "./turn-governance.js";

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
export async function governingPreference(
  root: string,
  targetPaths: readonly string[],
): Promise<TaskCanon> {
  return taskCanonOf(await readGoverningIndex(root).catch(() => null), targetPaths);
}
