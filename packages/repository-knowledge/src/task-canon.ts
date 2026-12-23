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
/** The rank constant of reciprocal rank fusion, the same the search engines fuse with. */
const RANK_FUSION_CONSTANT = 60;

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
 * ADR-0556 and ADR-0901: a document that names a target governs it. A document that names only a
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
  for (const target of targetPaths) {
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
 * Up to five documents that name a target come first: more targets first, then ranked order, then
 * path. Every other document is ordered by reciprocal rank fusion of its search rank with its
 * nearby weight. The narrowest directory counts as much as the first search rank, and one that
 * holds most named paths hardly counts. `hitOf` gives a document the search did not rank, or undefined when
 * the query may not return it.
 */
export function rankWithTaskCanon(
  ranked: readonly KnowledgeQueryHit[],
  canon: TaskCanon,
  hitOf: (path: string) => KnowledgeQueryHit | undefined,
  limit: number,
): KnowledgeQueryHit[] {
  const position = new Map(ranked.map((hit, index) => [hit.path, index] as const));
  const hits = new Map(ranked.map((hit) => [hit.path, hit] as const));
  for (const { path } of [...canon.named, ...canon.nearby]) {
    const hit = hits.get(path) ?? hitOf(path);
    if (hit !== undefined) hits.set(path, hit);
  }
  const strongestFirst = (left: WeightedDocument, right: WeightedDocument): number =>
    right.weight - left.weight ||
    (position.get(left.path) ?? ranked.length) - (position.get(right.path) ?? ranked.length) ||
    (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const first = canon.named
    .filter((document) => document.weight > 0 && hits.has(document.path))
    .sort(strongestFirst)
    .slice(0, MAXIMUM_NAMED_FIRST)
    .map((document) => document.path);
  const fused = new Map(
    ranked.map((hit, index) => [hit.path, 1 / (RANK_FUSION_CONSTANT + index + 1)] as const),
  );
  for (const { path, weight } of canon.nearby)
    if (weight > 0 && hits.has(path))
      fused.set(path, (fused.get(path) ?? 0) + weight / (RANK_FUSION_CONSTANT + 1));
  for (const path of first) fused.delete(path);
  const rest = [...fused]
    .map(([path, weight]) => ({ path, weight }))
    .sort(strongestFirst)
    .map((document) => document.path);
  return [...first, ...rest].slice(0, limit).map((path) => hits.get(path)!);
}
