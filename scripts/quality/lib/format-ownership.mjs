import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { posix, resolve } from "node:path";

import { parse } from "yaml";

const normalizationRoot = ".lervo/knowledge/document-normalizations";
const policyPath = ".lervo/knowledge/policy.yaml";
const prettierIgnore = ".prettierignore";
// The Lervo-managed block the knowledge store cleanup writes (migration.md "Prettier"). Schema 2
// may record a path's content hash on the comment line above it; schema 1 records none.
const frozenBegins = [
  "# lervo:begin knowledge-format-frozen schema=2",
  "# lervo:begin knowledge-format-frozen schema=1",
];
const frozenEnd = "# lervo:end knowledge-format-frozen";
const frozenHash = /^# (sha256:[a-f0-9]{64})$/u;
const documentManifestRoot = ".lervo/documents";
const legacyDocumentRegistry = ".lervo/documents.yaml";

function validRepositoryPath(path) {
  return (
    typeof path === "string" &&
    path !== "" &&
    path === posix.normalize(path) &&
    !posix.isAbsolute(path) &&
    path !== ".." &&
    !path.startsWith("../")
  );
}

// B2: while the repository holds its knowledge, a missing normalization folder fails instead of
// reading as no records, which would let Prettier rewrite every reviewed output.
async function normalizationRecordPaths(repositoryRoot) {
  try {
    const entries = await readdir(resolve(repositoryRoot, normalizationRoot), {
      recursive: true,
      withFileTypes: true,
    });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".yaml"))
      .map((entry) => resolve(entry.parentPath, entry.name))
      .sort();
  } catch (error) {
    if (error?.code === "ENOENT")
      throw new Error(
        `${normalizationRoot} is missing while this repository holds its knowledge (knowledge.authority: repository).`,
        { cause: error },
      );
    throw error;
  }
}

/** `store` once the cleanup pull request set `knowledge.authority: store`; otherwise `repository`. */
export async function repositoryKnowledgeAuthority(repositoryRoot) {
  try {
    const policy = parse(await readFile(resolve(repositoryRoot, policyPath), "utf8"));
    return policy?.knowledge?.authority === "store" ? "store" : "repository";
  } catch (error) {
    if (error?.code === "ENOENT") return "repository";
    throw error;
  }
}

/** The paths the frozen-list block of `.prettierignore` lists, or null when it has none. */
export async function frozenFormatPaths(repositoryRoot) {
  let text;
  try {
    text = await readFile(resolve(repositoryRoot, prettierIgnore), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  return frozenFormatPathsIn(text);
}

/**
 * The entries a `.prettierignore` text's frozen-list block lists, `{ path, contentHash }` with the
 * schema 2 hash above the path or null, or null when it has no block.
 */
export function frozenFormatEntriesIn(text) {
  const lines = text.split("\n");
  const begin = lines.findIndex((line) => frozenBegins.includes(line));
  const end = lines.indexOf(frozenEnd);
  if (begin < 0 || end < begin) return null;
  const entries = [];
  let hash = null;
  for (const line of lines.slice(begin + 1, end)) {
    const recorded = frozenHash.exec(line);
    if (recorded !== null) hash = recorded[1];
    else if (line !== "" && !line.startsWith("#")) {
      entries.push({ path: line.replace(/^\//u, ""), contentHash: hash });
      hash = null;
    } else hash = null;
  }
  return entries;
}

/**
 * A `.prettierignore` text without its frozen-list entries, so two versions that differ only in
 * the list compare equal: shrinking the list changes the format of the paths it releases only.
 */
export function formatIgnoreOutsideFrozenList(text) {
  const lines = text.split("\n");
  const begin = lines.findIndex((line) => frozenBegins.includes(line));
  const end = lines.indexOf(frozenEnd);
  if (begin < 0 || end < begin) return text;
  return [...lines.slice(0, begin), ...lines.slice(end)].join("\n");
}

/** The paths a `.prettierignore` text's frozen-list block lists, or null when it has none. */
export function frozenFormatPathsIn(text) {
  return frozenFormatEntriesIn(text)?.map((entry) => entry.path) ?? null;
}

async function contentHash(path) {
  try {
    return `sha256:${createHash("sha256")
      .update(await readFile(path))
      .digest("hex")}`;
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Store mode: a listed path that changed must leave the list in the same change, and a listed path
 * that no longer exists must leave it too; the list only shrinks. `changedPaths` reads the paths
 * changed since the merge base with main in CI, or staged locally, only in store mode.
 * `baseFrozenPaths` reads the list at that base, or null when the base has no block. The change
 * that writes the list, the cleanup pull request, is its snapshot: what it changes, such as the
 * documents whose inbound links it rewrites, is listed as it leaves them, so only a path the base
 * already listed must leave the list when it changes. A changed path whose schema 2 hash names its
 * current bytes stays: `lervo knowledge proposal apply` records the hash of what it wrote.
 */
export async function frozenFormatListProblems(
  repositoryRoot,
  changedPaths,
  baseFrozenPaths = () => frozenFormatPaths(repositoryRoot),
) {
  if ((await repositoryKnowledgeAuthority(repositoryRoot)) !== "store") return [];
  const text = await readFile(resolve(repositoryRoot, prettierIgnore), "utf8").catch((error) => {
    if (error?.code === "ENOENT") return "";
    throw error;
  });
  const entries = frozenFormatEntriesIn(text);
  if (entries === null) return [`${prettierIgnore} has no ${frozenBegins[0]} block.`];
  const changed = new Set(await changedPaths());
  const base = await baseFrozenPaths();
  const listedAtBase = base === null ? new Set() : new Set(base);
  const problems = [];
  for (const { path, contentHash: recorded } of entries) {
    if (base !== null && !listedAtBase.has(path))
      problems.push(`${path} was added to the frozen list, which only shrinks; delete its line.`);
    else if (
      listedAtBase.has(path) &&
      changed.has(path) &&
      (recorded === null || recorded !== (await contentHash(resolve(repositoryRoot, path))))
    )
      problems.push(
        `${path} changed but is still in the frozen list; delete its line, or record its new bytes' hash above it.`,
      );
    else if (
      !(await lstat(resolve(repositoryRoot, path)).then(
        () => true,
        () => false,
      ))
    )
      problems.push(`${path} is in the frozen list but no longer exists; delete its line.`);
  }
  return problems;
}

async function registryRecords(repositoryRoot) {
  let sharded = [];
  let legacy = null;
  try {
    const entries = await readdir(resolve(repositoryRoot, documentManifestRoot), {
      withFileTypes: true,
    });
    sharded = await Promise.all(
      entries
        .filter(
          (entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith(".yaml"),
        )
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(async (entry) => {
          const manifest = parse(
            await readFile(resolve(repositoryRoot, documentManifestRoot, entry.name), "utf8"),
          );
          if (manifest?.schemaVersion !== 1 || manifest?.record === undefined)
            throw new Error(`Invalid Lervo document manifest: ${entry.name}`);
          return manifest.record;
        }),
    );
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  try {
    legacy = parse(await readFile(resolve(repositoryRoot, legacyDocumentRegistry), "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  if (sharded.length > 0 && legacy !== null)
    throw new Error("Lervo document ownership storage is ambiguous.");
  if (legacy !== null) {
    if (
      legacy?.schemaVersion !== 1 ||
      typeof legacy?.documents !== "object" ||
      legacy.documents === null
    )
      throw new Error("Invalid legacy Lervo document ownership registry.");
    return Object.values(legacy.documents);
  }
  return sharded;
}

export async function lervoLifecycleOwnedFormatPaths(repositoryRoot) {
  const paths = new Set();
  const store = (await repositoryKnowledgeAuthority(repositoryRoot)) === "store";
  for (const record of await registryRecords(repositoryRoot)) {
    const mode = record?.ownership?.mode;
    if (
      !validRepositoryPath(record?.path) ||
      !["user", "managed_blocks", "lervo_generated"].includes(mode)
    )
      throw new Error("Invalid Lervo document ownership record.");
    if (mode !== "user") paths.add(record.path);
  }
  // In store mode the normalization records left the repository; the frozen list keeps their paths.
  if (store) {
    for (const path of (await frozenFormatPaths(repositoryRoot)) ?? []) paths.add(path);
    return paths;
  }
  for (const recordPath of await normalizationRecordPaths(repositoryRoot)) {
    const record = parse(await readFile(recordPath, "utf8"));
    if (
      ![1, 2].includes(record?.schemaVersion) ||
      (record.schemaVersion === 2 &&
        (record.byteOwnership?.owner !== "reviewer" ||
          record.byteOwnership?.rewritePolicy !== "reviewed_exact")) ||
      !Array.isArray(record.outputs) ||
      record.outputs.length === 0
    )
      throw new Error(`Invalid Lervo normalization ownership record: ${recordPath}`);
    for (const output of record.outputs) {
      if (!validRepositoryPath(output?.path))
        throw new Error(`Unsafe Lervo normalization output path: ${recordPath}`);
      paths.add(output.path);
    }
  }
  return paths;
}
