import { keepsRuleTitle } from "./durable-instruction-amendment.js";
import { sha256 } from "./integrity.js";
import type { KnowledgeFileOperation } from "./types.js";

const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/rule_[a-f0-9]{24}\.md$/u;

/** The most rules one statement can name in `replaces`. */
export const MAXIMUM_REPLACED_RULES = 16;

/** The `paths:` frontmatter list of one generated rule; an empty list means repository scope. */
export function generatedRuleScopePaths(content: string): string[] | null {
  const lines = content.split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const paths: string[] = [];
  let inPaths = false;
  for (const line of lines.slice(1, end)) {
    if (line === "paths:") {
      inPaths = true;
      continue;
    }
    if (!inPaths) continue;
    const item = /^ {2}- (".*")$/u.exec(line);
    if (item === null) break;
    try {
      paths.push(JSON.parse(item[1]!) as string);
    } catch {
      return null;
    }
  }
  return paths.sort();
}

/** The rule ID of a generated rule's path: its file name without `.md`. */
const ruleIdOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1, -".md".length);

/**
 * ADR-0561: a new owner rule replaces the older Lervo-generated rule it conflicts with when both
 * govern the same scope. User-owned instruction files are never deleted; a named rule that is not
 * generated, absent, or scoped differently is skipped and reported by reason.
 *
 * A classifier's `replaces` list alone never deletes a rule: on 2026-11-30 one listed three
 * unrelated owner rules, and they were gone until someone noticed (issue #830). A rule is
 * deleted only when the new rule declares the `replace` operation and its own text names the
 * older rule's ID, or it keeps the older rule's title, so it is an amendment of that rule
 * (ADR-0707), or it restates that rule because a section the rule cites changed (ADR-0809), which
 * names it as plainly. Every other rule the list would delete stays, is returned in `heldPaths`,
 * and is reported as `replacement_not_declared` or `replacement_not_named`.
 */
export async function planDurableInstructionReplacements(input: {
  /** Reads a generated rule's current text by its path, or null when there is none. */
  readRule: (path: string) => Promise<string | null>;
  replaces: readonly string[];
  scopePaths: readonly string[];
  targetPath: string;
  operation: string;
  /** The new rule's title; a rule that keeps it is amended, which names it. */
  title: string;
  /** The new rule's title, statement, and exceptions, where a replaced rule must be named. */
  text: string;
  /** ADR-0809: the generated rule this one restates from the same owner words; it is named. */
  restates?: string;
}): Promise<{
  operations: KnowledgeFileOperation[];
  heldPaths: string[];
  skippedReasonIds: string[];
}> {
  const operations: KnowledgeFileOperation[] = [];
  const heldPaths: string[] = [];
  const skipped = new Set<string>();
  const scope = JSON.stringify([...input.scopePaths].sort());
  for (const path of [...new Set(input.replaces)].sort()) {
    if (path === input.targetPath) continue;
    if (!GENERATED_RULE_PATH.test(path)) {
      skipped.add("replacement_not_generated_rule");
      continue;
    }
    const content = await input.readRule(path);
    if (content === null) {
      skipped.add("replacement_absent");
      continue;
    }
    if (JSON.stringify(generatedRuleScopePaths(content)) !== scope) {
      skipped.add("replacement_scope_differs");
      continue;
    }
    const held =
      input.operation !== "replace"
        ? "replacement_not_declared"
        : path === input.restates ||
            input.text.includes(ruleIdOf(path)) ||
            keepsRuleTitle(content, input.title)
          ? null
          : "replacement_not_named";
    if (held !== null) {
      skipped.add(held);
      heldPaths.push(path);
      continue;
    }
    operations.push({
      path,
      action: "delete",
      ownership: "lervo_generated",
      mediaType: "text/markdown",
      expectedCurrentHash: sha256(content),
      desiredHash: sha256("lervo:absent\n"),
      reason: "owner_rule_replaced",
    });
  }
  return { operations, heldPaths, skippedReasonIds: [...skipped] };
}
