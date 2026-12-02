// What the cleanup pull request writes (migration.md "Cleanup pull request" and "Prettier"): the
// store authority in the repository policy for readers without a store, and the frozen list of
// paths Prettier skips today. Pure text in and out; the Git adapter applies it.
import { posix } from "node:path";

import { parse } from "yaml";

/**
 * Schema 2 may record each path's content hash on a comment line directly above it. A path whose
 * current bytes still hash to it stays frozen when it changes, such as a document a proposal
 * rewrote, so Prettier never reformats bytes Lervo reviewed. A path with no hash behaves as in
 * schema 1: a change to it must delete its line. Schema 1 is read; schema 2 is written.
 */
export const KNOWLEDGE_FROZEN_LIST_BEGIN = "# lervo:begin knowledge-format-frozen schema=2";
const FROZEN_LIST_BEGIN_SCHEMA_1 = "# lervo:begin knowledge-format-frozen schema=1";
export const KNOWLEDGE_FROZEN_LIST_END = "# lervo:end knowledge-format-frozen";
const FROZEN_LIST_HASH = /^# (sha256:[a-f0-9]{64})$/u;

/** One listed path, with the content hash schema 2 recorded for it, or `null`. */
export interface KnowledgeFrozenListEntry {
  path: string;
  contentHash: string | null;
}

function repositoryPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path !== "" &&
    path === posix.normalize(path) &&
    !posix.isAbsolute(path) &&
    !path.startsWith("../")
  );
}

/**
 * The paths Prettier skips today, as `lervoLifecycleOwnedFormatPaths` derives them: every document
 * the ownership registry does not mark `user`, and every output of a normalization record. Once
 * the records leave the repository, this list is what keeps those bytes untouched.
 */
export function knowledgeFormatFrozenPaths(input: {
  documentRecords: readonly { path: string; ownership: { mode: string } }[];
  normalizationRecords: readonly string[];
}): string[] {
  const paths = new Set<string>();
  for (const record of input.documentRecords)
    if (record.ownership.mode !== "user" && repositoryPath(record.path)) paths.add(record.path);
  for (const text of input.normalizationRecords) {
    const record = parse(text) as { outputs?: { path?: unknown }[] } | null;
    for (const output of record?.outputs ?? [])
      if (repositoryPath(output?.path)) paths.add(output.path);
  }
  return [...paths].sort();
}

/**
 * The repository paths one normalization record names: its source and its outputs. Unparsable
 * text names none, so its record stands alone.
 */
export function normalizationRecordPaths(text: string): string[] {
  let record: { sourcePath?: unknown; outputs?: { path?: unknown }[] } | null;
  try {
    record = parse(text) as typeof record;
  } catch {
    return [];
  }
  return [record?.sourcePath, ...(record?.outputs ?? []).map((output) => output?.path)].filter(
    repositoryPath,
  );
}

function blockBounds(lines: readonly string[]): { begin: number; end: number } | null {
  const begin = lines.findIndex(
    (line) => line === KNOWLEDGE_FROZEN_LIST_BEGIN || line === FROZEN_LIST_BEGIN_SCHEMA_1,
  );
  const end = lines.indexOf(KNOWLEDGE_FROZEN_LIST_END);
  return begin < 0 || end < begin ? null : { begin, end };
}

/** The entries the frozen-list block lists, in either schema, or `null` when it has none. */
export function knowledgeFrozenListEntries(
  prettierignore: string,
): KnowledgeFrozenListEntry[] | null {
  const lines = prettierignore.split("\n");
  const bounds = blockBounds(lines);
  if (bounds === null) return null;
  const entries: KnowledgeFrozenListEntry[] = [];
  let hash: string | null = null;
  for (const line of lines.slice(bounds.begin + 1, bounds.end)) {
    const recorded = FROZEN_LIST_HASH.exec(line);
    if (recorded !== null) hash = recorded[1]!;
    else if (line !== "" && !line.startsWith("#")) {
      entries.push({ path: line.replace(/^\//u, ""), contentHash: hash });
      hash = null;
    } else hash = null;
  }
  return entries;
}

/** The paths the frozen-list block of `.prettierignore` lists, or `null` when it has none. */
export function knowledgeFrozenListPaths(prettierignore: string): string[] | null {
  return knowledgeFrozenListEntries(prettierignore)?.map((entry) => entry.path) ?? null;
}

/**
 * `.prettierignore` with its frozen-list block replaced in schema 2, or appended when it has none.
 * A plain path records no hash.
 */
export function withKnowledgeFrozenList(
  prettierignore: string,
  entries: readonly (string | KnowledgeFrozenListEntry)[],
): string {
  const block = [
    KNOWLEDGE_FROZEN_LIST_BEGIN,
    "# Lervo-managed. A change to a listed path deletes its line, unless its hash line above names the new bytes; the list only shrinks.",
    ...entries.flatMap((entry) => {
      const { path, contentHash } =
        typeof entry === "string" ? { path: entry, contentHash: null } : entry;
      return contentHash === null ? [`/${path}`] : [`# ${contentHash}`, `/${path}`];
    }),
    KNOWLEDGE_FROZEN_LIST_END,
  ];
  const lines = prettierignore.split("\n");
  const bounds = blockBounds(lines);
  if (bounds !== null)
    return [...lines.slice(0, bounds.begin), ...block, ...lines.slice(bounds.end + 1)].join("\n");
  const base =
    prettierignore === "" || prettierignore.endsWith("\n") ? prettierignore : `${prettierignore}\n`;
  return `${base}${base === "" ? "" : "\n"}${block.join("\n")}\n`;
}

/** `.prettierignore` without its frozen-list block, as it read before the cleanup added one. */
export function withoutKnowledgeFrozenList(prettierignore: string): string {
  const lines = prettierignore.split("\n");
  const bounds = blockBounds(lines);
  if (bounds === null) return prettierignore;
  const before = lines.slice(0, bounds.begin);
  if (before.at(-1) === "") before.pop();
  return [...before, ...lines.slice(bounds.end + 1)].join("\n");
}

/**
 * `.prettierignore` with `path`'s hash set to `contentHash`, so the path stays frozen with its new
 * bytes; written in schema 2. `null` when no block lists the path: nothing to keep frozen.
 */
export function withKnowledgeFrozenListHash(
  prettierignore: string,
  path: string,
  contentHash: string,
): string | null {
  const entries = knowledgeFrozenListEntries(prettierignore);
  if (entries === null || !entries.some((entry) => entry.path === path)) return null;
  return withKnowledgeFrozenList(
    prettierignore,
    entries.map((entry) => (entry.path === path ? { path, contentHash } : entry)),
  );
}

export type RepositoryKnowledgeAuthority = "repository" | "store";

/** The `knowledge.authority` the repository policy names; `repository` when it names none. */
export function repositoryPolicyKnowledgeAuthority(policy: unknown): RepositoryKnowledgeAuthority {
  const authority = (policy as { knowledge?: { authority?: unknown } } | null)?.knowledge
    ?.authority;
  return authority === "store" ? "store" : "repository";
}

/**
 * The policy text with `knowledge.authority` set, changing only that line or adding the section,
 * so every other byte the owner wrote stays as it is.
 */
export function withPolicyKnowledgeAuthority(
  policyText: string,
  authority: RepositoryKnowledgeAuthority,
): string {
  const lines = policyText.split("\n");
  const section = lines.findIndex((line) => /^knowledge:\s*$/u.test(line));
  if (section >= 0) {
    for (let index = section + 1; index < lines.length; index += 1) {
      const line = lines[index]!;
      if (line !== "" && !/^\s/u.test(line)) break;
      if (/^\s+authority:/u.test(line)) {
        lines[index] = `  authority: ${authority}`;
        return lines.join("\n");
      }
    }
    lines.splice(section + 1, 0, `  authority: ${authority}`);
    return lines.join("\n");
  }
  const base = policyText.endsWith("\n") ? policyText : `${policyText}\n`;
  return `${base}knowledge:\n  authority: ${authority}\n`;
}

/** The policy text naming `repository` authority where it names `store`; otherwise unchanged. */
export function withoutPolicyStoreAuthority(policyText: string): string {
  return repositoryPolicyKnowledgeAuthority(parse(policyText)) === "store"
    ? withPolicyKnowledgeAuthority(policyText, "repository")
    : policyText;
}

/**
 * What the CLI, session start, and the ADE say on a host whose store holds nothing for a project
 * whose repository moved its knowledge to the store (ADR-0687 "A fresh host", ADR-0694: no Hub).
 */
export const KNOWLEDGE_STORE_EMPTY_HOST_NOTICE =
  "This host has no Lervo knowledge yet. Import the store from another host: run `lervo knowledge store export` there, then `lervo knowledge store import --from <bundle>` here.";
