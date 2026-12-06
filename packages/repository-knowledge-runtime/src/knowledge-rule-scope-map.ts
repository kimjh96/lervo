// The repository map a rule scope derivation reads (rule lifecycle, "Deriving scope"): the files Git
// tracks, the workspace packages with their names and descriptions, the files each area holds, and
// the titles of the documents that specify the product. No file content reaches the derivation
// beyond those.
import { execFile } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { KnowledgeRuleScopeArea, KnowledgeRuleScopeMap } from "@lervo/repository-knowledge";

const run = promisify(execFile);

/** Documents whose titles the map carries: what specifies the product, not its history. */
const DOCUMENT_ROOTS = [
  "docs/specifications/",
  "docs/foundation/",
  "docs/product/",
  "docs/architecture/",
];
const MAXIMUM_DOCUMENTS = 700;
const MAXIMUM_AREAS = 200;
const TITLE_BYTES = 2048;
/**
 * The characters the areas' file lists may take together. Package manifests rarely describe their
 * package, so file names are what tells the derivation where a mechanism lives; the budget keeps the
 * map, and so each call, bounded in a larger repository.
 */
export const KNOWLEDGE_RULE_SCOPE_FILE_CHARACTERS = 120_000;

export interface KnowledgeRuleScopeRepository {
  map: KnowledgeRuleScopeMap;
  /** Every path Git tracks, which a derived path must match and a named document must be. */
  trackedPaths: string[];
  /** The commit the map was read at, so a derivation names what it saw. */
  head: string;
}

async function title(root: string, path: string): Promise<string | null> {
  const file = await open(resolve(root, path), "r").catch(() => null);
  if (file === null) return null;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(TITLE_BYTES), 0, TITLE_BYTES, 0);
    const heading = buffer
      .subarray(0, bytesRead)
      .toString("utf8")
      .split("\n")
      .find((line) => line.startsWith("# "));
    return heading === undefined ? null : heading.slice(2).trim().slice(0, 160);
  } finally {
    await file.close();
  }
}

type AreaHeading = Omit<KnowledgeRuleScopeArea, "files" | "filesOmitted">;

async function packageArea(root: string, manifest: string): Promise<AreaHeading | null> {
  try {
    const parsed = JSON.parse(await readFile(resolve(root, manifest), "utf8")) as {
      name?: unknown;
      description?: unknown;
    };
    return {
      path: manifest.slice(0, -"package.json".length),
      name: typeof parsed.name === "string" ? parsed.name : null,
      description: typeof parsed.description === "string" ? parsed.description.slice(0, 240) : null,
    };
  } catch {
    return null;
  }
}

/**
 * The last map read per checkout. The resident checks every cycle whether a derived scope still
 * has its files; while the commit stays the same, that costs one `git rev-parse`.
 */
const readAt = new Map<string, KnowledgeRuleScopeRepository>();

/** Reads the map at the checkout's current commit; Git failing is an error, never an empty map. */
export async function readKnowledgeRuleScopeRepository(
  root: string,
): Promise<KnowledgeRuleScopeRepository> {
  const head = (
    await run("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" })
  ).stdout.trim();
  const cached = readAt.get(root);
  if (cached?.head === head) return cached;
  const repository = await readAtHead(root, head);
  readAt.set(root, repository);
  return repository;
}

async function readAtHead(root: string, head: string): Promise<KnowledgeRuleScopeRepository> {
  const listed = await run("git", ["-C", root, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const trackedPaths = listed.stdout.split("\0").filter((path) => path !== "");
  const topLevel = [
    ...new Set(
      trackedPaths.filter((path) => path.includes("/")).map((path) => `${path.split("/")[0]}/`),
    ),
  ];
  const manifests = trackedPaths.filter((path) =>
    /^(?:apps|packages)\/[^/]+\/package\.json$/u.test(path),
  );
  const packages = (await Promise.all(manifests.map((path) => packageArea(root, path)))).filter(
    (area) => area !== null,
  );
  const documentPaths = trackedPaths
    .filter(
      (path) => path.endsWith(".md") && DOCUMENT_ROOTS.some((prefix) => path.startsWith(prefix)),
    )
    .slice(0, MAXIMUM_DOCUMENTS);
  const documents = (
    await Promise.all(
      documentPaths.map(async (path) => ({ path, title: (await title(root, path)) ?? path })),
    )
  ).sort((left, right) => (left.path < right.path ? -1 : 1));
  const headings = [
    ...topLevel.map((path) => ({ path, name: null, description: null })),
    ...packages,
  ].slice(0, MAXIMUM_AREAS);
  const documented = new Set(documents.map((document) => document.path));
  return {
    map: {
      areas: knowledgeRuleScopeAreaFiles(
        headings,
        trackedPaths.filter((path) => !documented.has(path) && !testPath(path)),
        KNOWLEDGE_RULE_SCOPE_FILE_CHARACTERS,
      ),
      documents,
    },
    trackedPaths,
    head,
  };
}

/** A test or its fixture: its area's glob covers it with the source, so the map leaves it out. */
function testPath(path: string): boolean {
  const segments = path.split("/");
  const name = segments.at(-1) ?? "";
  return (
    segments.some((segment) => ["test", "tests", "__tests__", "fixtures"].includes(segment)) ||
    /\.(?:test|spec)\.[^./]+$/u.test(name)
  );
}

/**
 * Gives each area the files it holds itself, relative to its path, within `budget` characters in
 * all. When the lists do not fit, every area gets the same share and an area that needs less gives
 * the rest to the others, so one large area never hides the small ones. An area cut to its share
 * keeps files spread evenly over its path order, so each part of it stays named, and counts the
 * rest in `filesOmitted`.
 */
export function knowledgeRuleScopeAreaFiles(
  headings: readonly AreaHeading[],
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
  const share = fairShare(lists.map(cost), budget);
  return headings.map((area, index) => {
    const files = lists[index] ?? [];
    const kept = spread(files, share);
    return { ...area, files: kept, filesOmitted: files.length - kept.length };
  });
}

/** A listed file costs its name, its JSON quotes, and a separator. */
function cost(files: readonly string[]): number {
  return files.reduce((sum, file) => sum + file.length + 3, 0);
}

/** The most files, evenly spaced over `files`, whose cost fits `share`. */
function spread(files: readonly string[], share: number): string[] {
  if (cost(files) <= share) return [...files];
  let count = Math.min(files.length, Math.floor((share * files.length) / cost(files)));
  for (; count > 0; count -= 1) {
    const picked = Array.from(
      { length: count },
      (_, index) => files[Math.floor((index * files.length) / count)] ?? "",
    );
    if (cost(picked) <= share) return picked;
  }
  return [];
}

/** The largest per-area share whose sum, each area capped at its own need, fits `budget`. */
function fairShare(needs: readonly number[], budget: number): number {
  const sorted = [...needs].sort((left, right) => left - right);
  let remaining = budget;
  for (const [index, need] of sorted.entries()) {
    const even = Math.floor(remaining / (sorted.length - index));
    if (need > even) return even;
    remaining -= need;
  }
  return Number.POSITIVE_INFINITY;
}
