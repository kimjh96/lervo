// What each area of the rule scope derivation's map names of its files (rule lifecycle, "Deriving
// scope"): every file by name when the lists fit, and name groups when they do not, so that every
// file of an area always matches one of its entries (Orin's review of #1290).
import type { KnowledgeRuleScopeArea } from "@lervo/repository-knowledge";

export type KnowledgeRuleScopeAreaHeading = Omit<KnowledgeRuleScopeArea, "files" | "filesGrouped">;

/**
 * How finely an area names its files, finest first: whole names; names cut to their first 3, 2, or
 * 1 dash-separated parts; one entry per directory; the whole area.
 */
const LEVELS = ["names", 3, 2, 1, "directories", "area"] as const;
type Level = (typeof LEVELS)[number];

/** A listed entry costs its text, its JSON quotes, and a separator. */
function cost(entries: readonly string[]): number {
  return entries.reduce((sum, entry) => sum + entry.length + 3, 0);
}

/** The entries that name `files` at `level`; each file matches exactly one of them. */
function entriesAt(files: readonly string[], level: Level): string[] {
  if (level === "names") return [...files];
  if (level === "area") return files.length === 0 ? [] : ["**"];
  const members = new Map<string, string[]>();
  for (const file of files) {
    const slash = file.lastIndexOf("/") + 1;
    const directory = file.slice(0, slash);
    const parts = file.slice(slash).split("-");
    const entry =
      level === "directories"
        ? `${directory}*`
        : parts.length <= level
          ? file
          : `${directory}${parts.slice(0, level).join("-")}-*`;
    // Appended in place: copying the list per file made a group of n files cost n^2 (Bora, #1290).
    const grouped = members.get(entry);
    if (grouped === undefined) members.set(entry, [file]);
    else grouped.push(file);
  }
  // A group of one file is named as the file itself.
  return [...members]
    .map(([entry, grouped]) => (grouped.length === 1 ? (grouped[0] ?? entry) : entry))
    .sort();
}

/**
 * Gives each area the files it holds itself, relative to its path, within `budget` characters in
 * all. While the lists do not fit, the area whose list is longest names its files one level more
 * coarsely, so a large area gives way before a small one loses any name. An area with a group says
 * so in `filesGrouped`; every file of an area still matches one of its entries.
 */
export function knowledgeRuleScopeAreaFiles(
  headings: readonly KnowledgeRuleScopeAreaHeading[],
  paths: readonly string[],
  budget: number,
): KnowledgeRuleScopeArea[] {
  const byLength = [...headings].sort((left, right) => right.path.length - left.path.length);
  const held = new Map<string, string[]>(headings.map((area) => [area.path, []]));
  for (const path of paths) {
    const area = byLength.find((candidate) => path.startsWith(candidate.path));
    if (area !== undefined) held.get(area.path)?.push(path.slice(area.path.length));
  }
  const lists = headings.map((area) => (held.get(area.path) ?? []).sort());
  const levels = lists.map(() => 0);
  const entries = lists.map((files) => entriesAt(files, "names"));
  const costs = entries.map(cost);
  const total = () => costs.reduce((sum, value) => sum + value, 0);
  while (total() > budget) {
    let widest = -1;
    for (const [index, value] of costs.entries())
      if ((levels[index] ?? 0) < LEVELS.length - 1 && (widest < 0 || value > (costs[widest] ?? 0)))
        widest = index;
    if (widest < 0) break;
    const level = (levels[widest] ?? 0) + 1;
    levels[widest] = level;
    entries[widest] = entriesAt(lists[widest] ?? [], LEVELS[level] ?? "area");
    costs[widest] = cost(entries[widest] ?? []);
  }
  return headings.map((area, index) => {
    const files = entries[index] ?? [];
    return { ...area, files, filesGrouped: files.some((entry) => entry.endsWith("*")) };
  });
}
