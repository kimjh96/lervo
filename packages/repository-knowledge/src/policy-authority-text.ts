// The `knowledge.authority` a repository's policy file names, for readers without a store
// (migration.md "Repository authority"). Pure text in and out. The file belongs to the repository's
// owner, so a change finds its place by YAML structure and leaves every other byte as written.
import { isMap, isScalar, parse, parseDocument, type YAMLMap } from "yaml";

import { RepositoryKnowledgeError } from "./types.js";

export type RepositoryKnowledgeAuthority = "repository" | "store";

/** The `knowledge.authority` the repository policy names; `repository` when it names none. */
export function repositoryPolicyKnowledgeAuthority(policy: unknown): RepositoryKnowledgeAuthority {
  const authority = (policy as { knowledge?: { authority?: unknown } } | null)?.knowledge
    ?.authority;
  return authority === "store" ? "store" : "repository";
}

/** The `knowledge.authority` a policy file's text names, such as one read from a branch. */
export function policyTextKnowledgeAuthority(policyText: string): RepositoryKnowledgeAuthority {
  return repositoryPolicyKnowledgeAuthority(parse(policyText));
}

/** One replacement of `policyText[start, end)`. */
interface Splice {
  start: number;
  end: number;
  text: string;
}

function pairOf(map: YAMLMap, key: string) {
  return map.items.find((item) => isScalar(item.key) && item.key.value === key);
}

function rangeOf(node: unknown): { start: number; end: number } | null {
  const range = (node as { range?: [number, number, number] | null } | null)?.range;
  return range ? { start: range[0], end: range[1] } : null;
}

/** Puts `authority` first in a section that has none; the next key keeps its own indentation. */
function firstKey(policyText: string, section: YAMLMap, authority: string): Splice | null {
  const range = rangeOf(section);
  if (range === null) return null;
  if (section.flow) {
    const at = range.start + 1;
    return {
      start: at,
      end: at,
      text: ` authority: ${authority}${section.items.length ? "," : ""}`,
    };
  }
  const lineStart = policyText.lastIndexOf("\n", range.start - 1) + 1;
  const indentation = policyText.slice(lineStart, range.start);
  return {
    start: range.start,
    end: range.start,
    text: `authority: ${authority}\n${indentation}`,
  };
}

/** Where the text must change, or `null` when its structure leaves no place for the authority. */
function authoritySplice(policyText: string, authority: string): Splice | null {
  const root = parseDocument(policyText).contents;
  if (root !== null && !isMap(root)) return null;
  const pair = root === null ? undefined : pairOf(root, "knowledge");
  if (pair === undefined) {
    const lineEnd = policyText === "" || policyText.endsWith("\n") ? "" : "\n";
    const end = policyText.length;
    return { start: end, end, text: `${lineEnd}knowledge:\n  authority: ${authority}\n` };
  }
  if (isMap(pair.value)) {
    const named = pairOf(pair.value, "authority");
    if (named === undefined) return firstKey(policyText, pair.value, authority);
    const range = rangeOf(named.value);
    if (range === null) return null;
    if (range.start !== range.end) return { ...range, text: authority };
    // The empty value of `authority: # why` may lie behind the comment, so the colon is the place.
    const authorityKey = rangeOf(named.key);
    const colon = authorityKey === null ? -1 : policyText.indexOf(":", authorityKey.end);
    return colon < 0 ? null : { start: colon + 1, end: colon + 1, text: ` ${authority}` };
  }
  const key = rangeOf(pair.key);
  const value = rangeOf(pair.value);
  if (key === null || value === null || !isScalar(pair.value) || pair.value.value !== null)
    return null;
  if (value.start !== value.end) return { ...value, text: `{ authority: ${authority} }` };
  const newline = policyText.indexOf("\n", key.end);
  const at = newline < 0 ? policyText.length : newline;
  return { start: at, end: at, text: `\n  authority: ${authority}` };
}

/** Whether the text reads as valid YAML that names exactly this authority. */
function names(policyText: string, authority: RepositoryKnowledgeAuthority): boolean {
  try {
    return (
      (parse(policyText) as { knowledge?: { authority?: unknown } } | null)?.knowledge
        ?.authority === authority
    );
  } catch {
    return false;
  }
}

/**
 * The policy text with `knowledge.authority` set, changing only that value or adding it, so every
 * other byte the owner wrote, comments included, stays as it is. The result is read back before it
 * is returned: a text it cannot change that way throws, so no caller writes a policy that names
 * something else or no longer parses.
 */
export function withPolicyKnowledgeAuthority(
  policyText: string,
  authority: RepositoryKnowledgeAuthority,
): string {
  if (names(policyText, authority)) return policyText;
  const splice = authoritySplice(policyText, authority);
  if (splice !== null) {
    const changed = policyText.slice(0, splice.start) + splice.text + policyText.slice(splice.end);
    if (names(changed, authority)) return changed;
  }
  throw new RepositoryKnowledgeError(
    "knowledge_policy_authority_unwritable",
    `Lervo could not set knowledge.authority to ${authority} in .lervo/knowledge/policy.yaml without changing other parts of it, so it left the file as it is. Write \`authority: ${authority}\` under \`knowledge:\` by hand, then run the command again.`,
  );
}

/** The policy text naming `repository` authority where it names `store`; otherwise unchanged. */
export function withoutPolicyStoreAuthority(policyText: string): string {
  return policyTextKnowledgeAuthority(policyText) === "store"
    ? withPolicyKnowledgeAuthority(policyText, "repository")
    : policyText;
}
