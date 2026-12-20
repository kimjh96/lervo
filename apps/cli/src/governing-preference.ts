import { existsSync } from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";

import { nearestGoverningDocumentsFor } from "@lervo/repository-knowledge";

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
 * ADR-0556: canonical documents that name the target paths, weighted by how many they name. Each
 * target takes only the nearest level a document names (ADR-0852 §8), and a named Markdown
 * document governs itself; the query keeps only preferred paths its corpus holds, so a named file
 * that is no canonical document is dropped there. A missing governing index still prefers the
 * named documents themselves.
 */
export async function governingPreference(
  root: string,
  targetPaths: readonly string[],
): Promise<{ path: string; weight: number }[]> {
  if (targetPaths.length === 0) return [];
  const index = await readGoverningIndex(root).catch(() => null);
  const counts = new Map<string, number>();
  for (const target of targetPaths) {
    const governing = /\.mdx?$/iu.test(target)
      ? [target]
      : index === null
        ? []
        : nearestGoverningDocumentsFor(index, target);
    for (const document of governing) counts.set(document, (counts.get(document) ?? 0) + 1);
  }
  return [...counts].map(([path, weight]) => ({ path, weight }));
}
