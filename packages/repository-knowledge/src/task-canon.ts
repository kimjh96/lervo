import { nearestGoverningLevelFor, type GoverningIndex } from "./document-governing-index.js";
import type { KnowledgeQueryHit } from "./types.js";

export interface WeightedDocument {
  path: string;
  weight: number;
}

/** The canonical documents that name a task's target paths, split by what the naming proves. */
export interface TaskCanon {
  /** Documents that name a target itself; weight is how many targets they name. */
  named: readonly WeightedDocument[];
  /**
   * Documents that name only a directory holding a target; weight is the mean over the targets of
   * how much that directory narrows the repository, from 0 to 1.
   */
  nearby: readonly WeightedDocument[];
}

const MAXIMUM_NAMED_FIRST = 5;

/**
 * How much naming `directory` narrows the repository: the inverse frequency of the paths canon
 * names, scaled to 1 for a level that holds no other named path and 0 for one that holds them all.
 */
function narrowing(namedPaths: readonly string[], directory: string): number {
  if (namedPaths.length <= 1) return 1;
  const held = namedPaths.filter(
    (path) => path === directory || path.startsWith(`${directory}/`),
  ).length;
  return 1 - Math.log(held) / Math.log(namedPaths.length);
}

/**
 * ADR-0556 and ADR-0903: a document that names a target governs it. A document that names only a
 * directory above the target, or a target that itself holds other named paths, says where the task
 * is, not what decides it. A target takes only its nearest named level (ADR-0852 §8), and a named
 * Markdown document governs itself; without an index only those are known.
 */
export function taskCanonOf(
  index: GoverningIndex | null,
  targetPaths: readonly string[],
): TaskCanon {
  const named = new Map<string, number>();
  const nearby = new Map<string, number>();
  const add = (weights: Map<string, number>, document: string, weight: number) =>
    weights.set(document, (weights.get(document) ?? 0) + weight);
  const namedPaths = [
    ...new Set(Object.keys(index?.entries ?? {}).map((path) => path.replace(/\/$/u, ""))),
  ];
  const narrowings = new Map<string, number>();
  for (const targetPath of targetPaths) {
    const target = targetPath.replace(/\/+$/u, "");
    if (/\.mdx?$/iu.test(target)) {
      add(named, target, 1);
      continue;
    }
    const level = index === null ? null : nearestGoverningLevelFor(index, target);
    if (level === null) continue;
    const weight = narrowings.get(level.key) ?? narrowing(namedPaths, level.key);
    narrowings.set(level.key, weight);
    const namesTarget = level.key === target && weight === 1;
    for (const document of level.documents)
      if (namesTarget) add(named, document, 1);
      else add(nearby, document, weight / targetPaths.length);
  }
  const weighted = (weights: Map<string, number>) =>
    [...weights].map(([path, weight]) => ({ path, weight }));
  return { named: weighted(named), nearby: weighted(nearby) };
}

/**
 * The documents the request names come first, in its order, all of them (ADR-0929). Documents that
 * name a target fill up to five first places with them: more targets first, then ranked order, then
 * path. Every other document keeps its search rank, less the share its nearby weight takes off: a
 * directory that narrows by a fifth passes at most a fifth of the better matches, and the
 * narrowest passes them all. `hitOf` gives a document the search did not rank, or undefined when
 * the query may not return it; such a document starts right after the last ranked one.
 */
export function rankWithTaskCanon(
  ranked: readonly KnowledgeQueryHit[],
  canon: TaskCanon,
  hitOf: (path: string) => KnowledgeQueryHit | undefined,
  limit: number,
  requested: readonly string[] = [],
): KnowledgeQueryHit[] {
  const rankOf = new Map(ranked.map((hit, index) => [hit.path, index + 1] as const));
  const hits = new Map(ranked.map((hit) => [hit.path, hit] as const));
  const canonPaths = [...canon.named, ...canon.nearby].map(({ path }) => path);
  for (const path of [...requested, ...canonPaths]) {
    const hit = hits.get(path) ?? hitOf(path);
    if (hit !== undefined) hits.set(path, hit);
  }
  const searchRank = (path: string): number => rankOf.get(path) ?? ranked.length + 1;
  const bySearch = (left: string, right: string): number =>
    searchRank(left) - searchRank(right) || (left < right ? -1 : left > right ? 1 : 0);
  const requestedFirst = requested.filter((path) => hits.has(path));
  const governingFirst = canon.named
    .filter(({ path, weight }) => weight > 0 && hits.has(path) && !requestedFirst.includes(path))
    .sort((left, right) => right.weight - left.weight || bySearch(left.path, right.path))
    .slice(0, Math.max(0, MAXIMUM_NAMED_FIRST - requestedFirst.length))
    .map((document) => document.path);
  const first = [...requestedFirst, ...governingFirst];
  const nearbyWeight = new Map(canon.nearby.map(({ path, weight }) => [path, weight] as const));
  const position = (path: string): number => searchRank(path) * (1 - (nearbyWeight.get(path) ?? 0));
  const rest = [...hits.keys()]
    .filter((path) => !first.includes(path) && (rankOf.has(path) || nearbyWeight.has(path)))
    .sort((left, right) => position(left) - position(right) || bySearch(left, right));
  return [...first, ...rest].slice(0, limit).map((path) => hits.get(path)!);
}
