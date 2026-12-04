// ADR-0707: an owner's amendment of a rule they stated earlier. The owner changes one clause, and
// the new rule keeps the rest of the earlier rule's text. Comparing the two clause by clause tells
// which clauses the earlier rule backs, because they are its own text, and which changed, so only
// those need the owner's new words. The comparison is of exact text, never of meaning: a clause
// reworded in any way counts as changed.
import { ownerSentences } from "./owner-words.js";

export type RulePart = "title" | "statement" | "exceptions";

/** A rule as an amendment compares it. */
export interface RuleText {
  title: string;
  statement: string;
  exceptions: readonly string[];
}

/** How a new rule differs from the one rule it amends. */
export interface RuleAmendment {
  /** The amended rule's path. */
  path: string;
  /** The amended rule's own clauses that the new rule keeps word for word. */
  unchangedClauses: Array<{ part: RulePart; text: string }>;
  /** Each run of clauses the new rule rewrites (`before`, `after`), adds, or drops. */
  changedClauses: Array<{ part: RulePart; before: string[]; after: string[] }>;
}

const collapsed = (text: string): string => text.replace(/\s+/gu, " ").trim();

/** A stored rule's title, statement, and exceptions; null when the text is no stored rule. */
export function storedRuleText(content: string): RuleText | null {
  const lines = content.replace(/^---\n[\s\S]*?\n---\n/u, "").split("\n");
  const heading = lines.findIndex((line) => /^# \S/u.test(line));
  if (heading < 0) return null;
  const body = lines.slice(heading + 1);
  const exceptionsAt = body.indexOf("## Exceptions");
  return {
    title: collapsed(lines[heading]!.slice(2)),
    statement: (exceptionsAt < 0 ? body : body.slice(0, exceptionsAt)).join("\n").trim(),
    exceptions:
      exceptionsAt < 0
        ? []
        : body.slice(exceptionsAt + 1).flatMap((line) => /^- (.+)$/u.exec(line)?.[1] ?? []),
  };
}

/** Whether the owner stated a stored rule (`authority: explicit_user`) rather than an agent inferring it. */
function ownerStated(content: string): boolean {
  const frontmatter = /^---\n([\s\S]*?)\n---\n/u.exec(content)?.[1] ?? "";
  return /^\s+authority: explicit_user$/mu.test(frontmatter);
}

/** Whether a stored rule has this title, so a new rule with it amends that rule. */
export function keepsRuleTitle(content: string, title: string): boolean {
  return storedRuleText(content)?.title === collapsed(title);
}

/** A text's clauses: its sentences, each split at a semicolon outside brackets. */
function clauses(text: string): string[] {
  return ownerSentences(text).flatMap((sentence) => {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < sentence.length; index += 1) {
      const character = sentence[index]!;
      if ("([{".includes(character)) depth += 1;
      else if (")]}".includes(character)) depth = Math.max(0, depth - 1);
      else if (character === ";" && depth === 0) {
        parts.push(sentence.slice(start, index));
        start = index + 1;
      }
    }
    parts.push(sentence.slice(start));
    return parts.map(collapsed).filter((part) => /[\p{L}\p{N}]/u.test(part));
  });
}

/** The clauses of one part both rules keep, in order, and the runs between them that differ. */
function compare(
  part: RulePart,
  before: readonly string[],
  after: readonly string[],
): Pick<RuleAmendment, "unchangedClauses" | "changedClauses"> {
  // Longest common subsequence; a rule has at most a few dozen clauses.
  const kept = Array.from({ length: before.length + 1 }, () =>
    Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i -= 1)
    for (let j = after.length - 1; j >= 0; j -= 1)
      kept[i]![j] =
        before[i] === after[j]
          ? kept[i + 1]![j + 1]! + 1
          : Math.max(kept[i + 1]![j]!, kept[i]![j + 1]!);
  const result: Pick<RuleAmendment, "unchangedClauses" | "changedClauses"> = {
    unchangedClauses: [],
    changedClauses: [],
  };
  let run = { before: [] as string[], after: [] as string[] };
  const close = () => {
    if (run.before.length > 0 || run.after.length > 0) result.changedClauses.push({ part, ...run });
    run = { before: [], after: [] };
  };
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      close();
      result.unchangedClauses.push({ part, text: before[i]! });
      i += 1;
      j += 1;
    } else if (j < after.length && (i === before.length || kept[i]![j + 1]! >= kept[i + 1]![j]!))
      run.after.push(after[j++]!);
    else run.before.push(before[i++]!);
  }
  close();
  return result;
}

function amendment(path: string, earlier: RuleText, proposed: RuleText): RuleAmendment {
  const parts = [
    compare("title", [collapsed(earlier.title)], [collapsed(proposed.title)]),
    compare("statement", clauses(earlier.statement), clauses(proposed.statement)),
    compare(
      "exceptions",
      earlier.exceptions.flatMap(clauses),
      proposed.exceptions.flatMap(clauses),
    ),
  ];
  return {
    path,
    unchangedClauses: parts.flatMap((part) => part.unchangedClauses),
    changedClauses: parts.flatMap((part) => part.changedClauses),
  };
}

/**
 * How `proposed` amends the one replaced rule it keeps clauses of; null when it keeps none of any,
 * so it is a new statement, or when it keeps clauses of more than one, so no single earlier rule
 * backs what it keeps. Only a rule the owner stated backs anything: an inferred rule's clauses were
 * never the owner's words. A replaced rule whose text is unknown backs nothing. `text` must be the
 * rule's whole text: a cut-off tail would show as clauses the amendment changed.
 */
export function ruleAmendment(
  replaces: ReadonlyArray<{ path: string; text: string | null }>,
  proposed: RuleText,
): RuleAmendment | null {
  const amended = replaces.flatMap((rule) => {
    const earlier =
      rule.text === null || !ownerStated(rule.text) ? null : storedRuleText(rule.text);
    if (earlier === null) return [];
    const compared = amendment(rule.path, earlier, proposed);
    return compared.unchangedClauses.length === 0 ? [] : [compared];
  });
  return amended.length === 1 ? amended[0]! : null;
}
