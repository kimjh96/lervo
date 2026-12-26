// The repository map a rule scope derivation reads (rule lifecycle, "Deriving scope"): the files Git
// tracks, the workspace packages with their names and descriptions, the files each area holds, and
// the titles of the documents that specify the product. No file content is in the map beyond
// those.
import { execFile } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import type { KnowledgeRuleScopeArea, KnowledgeRuleScopeMap } from "@lervo/repository-knowledge";

import {
  knowledgeRuleScopeAreaFiles,
  type KnowledgeRuleScopeAreaHeading,
} from "./knowledge-rule-scope-area-files.js";
import {
  knowledgeRuleScopeTextSearchAt,
  type KnowledgeRuleScopeTextSearch,
} from "./knowledge-rule-scope-text-search.js";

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
 * The characters the areas' file lists may take together, once for tests and once for every other
 * file. Package manifests rarely describe their package, so file names are what tells the derivation
 * where a mechanism lives; the budget keeps the map, and so each call, bounded in a larger repository.
 */
export const KNOWLEDGE_RULE_SCOPE_FILE_CHARACTERS = 120_000;

export interface KnowledgeRuleScopeRepository {
  map: KnowledgeRuleScopeMap;
  /** Every path Git tracks, which a derived path must match and a named document must be. */
  trackedPaths: string[];
  /** The commit the map was read at, so a derivation names what it saw. */
  head: string;
  /** Where texts occur in that commit's files; only counts and paths leave it (ADR-1010). */
  findTexts: KnowledgeRuleScopeTextSearch;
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

async function packageArea(
  root: string,
  manifest: string,
): Promise<KnowledgeRuleScopeAreaHeading | null> {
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
      areas: areasWithTests(
        headings,
        trackedPaths.filter((path) => !documented.has(path)),
      ),
      documents,
    },
    trackedPaths,
    head,
    findTexts: knowledgeRuleScopeTextSearchAt(root, head),
  };
}

/**
 * Tests share a budget of their own (ADR-0946): counted with the rest, a repository's many tests
 * would make its other files' names coarser, and those names are what places a mechanism.
 */
function areasWithTests(
  headings: readonly KnowledgeRuleScopeAreaHeading[],
  paths: readonly string[],
): KnowledgeRuleScopeArea[] {
  const listed = (held: readonly string[]) =>
    knowledgeRuleScopeAreaFiles(headings, held, KNOWLEDGE_RULE_SCOPE_FILE_CHARACTERS);
  const tests = listed(paths.filter(testPath));
  return listed(paths.filter((path) => !testPath(path))).map((area, index) => {
    const own = tests[index];
    if (own === undefined) return area;
    return {
      ...area,
      // Both lists can name the same group, such as `**` for a whole area.
      files: [...new Set([...area.files, ...own.files])],
      filesGrouped: area.filesGrouped || own.filesGrouped,
    };
  });
}

/** A test or its fixture, which a rule may govern as it governs any other file. */
function testPath(path: string): boolean {
  const segments = path.split("/");
  const name = segments.at(-1) ?? "";
  return (
    segments.some((segment) => ["test", "tests", "__tests__", "fixtures"].includes(segment)) ||
    /\.(?:test|spec)\.[^./]+$/u.test(name)
  );
}
