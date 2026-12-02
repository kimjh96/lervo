// What the cleanup pull request writes (migration.md "Cleanup pull request" and "Prettier"): the
// store authority in the repository policy for readers without a store, and the frozen list of
// paths Prettier skips today. Pure text in and out; the Git adapter applies it.
import { posix } from "node:path";

import { parse } from "yaml";

export const KNOWLEDGE_FROZEN_LIST_BEGIN = "# lervo:begin knowledge-format-frozen schema=1";
export const KNOWLEDGE_FROZEN_LIST_END = "# lervo:end knowledge-format-frozen";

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

/** The paths the frozen-list block of `.prettierignore` lists, or `null` when it has none. */
export function knowledgeFrozenListPaths(prettierignore: string): string[] | null {
  const lines = prettierignore.split("\n");
  const begin = lines.indexOf(KNOWLEDGE_FROZEN_LIST_BEGIN);
  const end = lines.indexOf(KNOWLEDGE_FROZEN_LIST_END);
  if (begin < 0 || end < begin) return null;
  return lines
    .slice(begin + 1, end)
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.replace(/^\//u, ""));
}

/** `.prettierignore` with its frozen-list block replaced, or appended when it has none. */
export function withKnowledgeFrozenList(prettierignore: string, paths: readonly string[]): string {
  const block = [
    KNOWLEDGE_FROZEN_LIST_BEGIN,
    "# Lervo-managed. A pull request that changes a listed path deletes its line; the list only shrinks.",
    ...paths.map((path) => `/${path}`),
    KNOWLEDGE_FROZEN_LIST_END,
  ];
  const lines = prettierignore.split("\n");
  const begin = lines.indexOf(KNOWLEDGE_FROZEN_LIST_BEGIN);
  const end = lines.indexOf(KNOWLEDGE_FROZEN_LIST_END);
  if (begin >= 0 && end > begin)
    return [...lines.slice(0, begin), ...block, ...lines.slice(end + 1)].join("\n");
  const base =
    prettierignore === "" || prettierignore.endsWith("\n") ? prettierignore : `${prettierignore}\n`;
  return `${base}${base === "" ? "" : "\n"}${block.join("\n")}\n`;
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

/**
 * What the CLI, session start, and the ADE say on a host whose store holds nothing for a project
 * whose repository moved its knowledge to the store (ADR-0687 "A fresh host", ADR-0694: no Hub).
 */
export const KNOWLEDGE_STORE_EMPTY_HOST_NOTICE =
  "This host has no Lervo knowledge yet. Import the store from another host: run `lervo knowledge store export` there, then `lervo knowledge store import --from <bundle>` here.";
