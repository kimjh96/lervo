// ADR-0743, the `tool_call` point: a check Lervo runs on the call itself, at the pre-tool hook,
// that refuses it before it runs. A rule's profile names one by its exact check text, as a `ci`
// point names a workflow job; any other `tool_call` check only delivers the rule, and the turn
// judge reads that turn. No denial reads a command's or a program's text (ADR-0808): only the
// structured path fields of a call. Nothing here reads files, the store, or the clock.
import { isAbsolute, relative, sep } from "node:path";

/** The denials Lervo implements, each named in a profile as `deny <name>[ <argument>]`. */
export const KNOWLEDGE_RULE_CALL_DENIALS = ["path"] as const;
export type KnowledgeRuleCallDenialName = (typeof KNOWLEDGE_RULE_CALL_DENIALS)[number];

/** A call that runs in, or names, a path under `under`, written absolute or from `~`. */
export type KnowledgeRuleCallDenial = { name: "path"; under: string };

/**
 * Denials ADR-0808 retired, which read a call's command text. A stored profile that still names
 * one keeps its point, and the point only delivers the rule.
 */
const RETIRED_DENIAL = /^deny (github_review|pull_request_title)$/u;
const PATH_DENIAL = /^deny path (~|~\/\S*|\/\S*)$/u;

/**
 * The denial a `tool_call` check names, null for a check that only delivers the rule, a retired
 * denial included, or `invalid` for one written as a denial Lervo does not implement, which a
 * profile refuses.
 */
export function knowledgeRuleCallDenial(check: string): KnowledgeRuleCallDenial | null | "invalid" {
  if (!check.startsWith("deny ") || RETIRED_DENIAL.test(check)) return null;
  const path = PATH_DENIAL.exec(check);
  if (path === null) return "invalid";
  return { name: "path", under: path[1]!.replace(/(?<=.)\/+$/u, "") };
}

/** What the hook knows of one tool call: every path its structured fields name. */
export interface KnowledgeRuleCallFacts {
  /**
   * Absolute paths, from the provider's reading (`namedPaths`), or null when that reading failed:
   * a `path` denial then refuses the call, since it cannot tell the call stays out.
   */
  namedPaths: readonly string[] | null;
  /** The home directory a `~` in a `path` denial means. */
  home: string;
  /**
   * Where a path really is once its symbolic links are followed, or absent where Lervo cannot
   * look: a `path` denial compares both ends as written and as followed, so a link into the
   * directory, or one the directory is, reaches it either way.
   */
  realPath?: (path: string) => string;
}

/** A glob segment as a whole-name pattern: `*` any name part, `?` one character, `[...]` a class. */
function segmentPattern(segment: string): RegExp {
  let source = "";
  for (let at = 0; at < segment.length; at += 1) {
    const character = segment[at]!;
    const close = character === "[" ? segment.indexOf("]", at + 2) : -1;
    if (character === "*") source += ".*";
    else if (character === "?") source += ".";
    else if (close !== -1) {
      const inner = segment.slice(at + 1, close).replace(/^!/u, "^");
      source += `[${inner.replace(/[\\\]]/gu, "\\$&")}]`;
      at = close;
    } else source += character.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
  }
  return new RegExp(`^${source}$`, "u");
}

/** Whether some path `pattern`'s segments match is `directory`'s segments or below them. */
function reachesUnder(pattern: readonly string[], directory: readonly string[]): boolean {
  if (directory.length === 0) return true;
  const [segment, ...rest] = pattern;
  if (segment === undefined) return false;
  // `**` matches any depth, so it can stand for the rest of the directory.
  if (segment === "**") return true;
  return segmentPattern(segment).test(directory[0]!) && reachesUnder(rest, directory.slice(1));
}

/**
 * Whether `path` is `directory` or inside it, or, for a glob pattern such as `o*\/x`, whether some
 * path it matches is. Names are compared without regard to case: Lervo runs on one Mac (owner
 * rule `rule_d7e1`), whose file system takes `~/ORCA` as `~/orca`.
 */
function under(path: string, directory: string): boolean {
  const [written, inside] = [path.toLowerCase(), directory.toLowerCase()];
  if (!/[*?[]/u.test(written)) {
    const within = relative(inside, written);
    return within === "" || (!within.startsWith("..") && !isAbsolute(within));
  }
  const segments = (text: string) => text.split(sep).filter((segment) => segment !== "");
  return reachesUnder(segments(written), segments(inside));
}

/**
 * What the call does that `denial` refuses, or null when it does nothing the denial covers. A call
 * the provider's reading could not read is refused with that reason, never let pass unchecked.
 */
export function knowledgeRuleCallBreach(
  denial: KnowledgeRuleCallDenial,
  facts: KnowledgeRuleCallFacts,
): string | null {
  if (facts.namedPaths === null)
    return `Lervo could not read which paths it reaches, so it cannot tell it stays out of ${denial.under}`;
  const written = denial.under === "~" ? facts.home : denial.under.replace(/^~(?=\/)/u, facts.home);
  const follow = (path: string) => [path, ...(facts.realPath ? [facts.realPath(path)] : [])];
  const directories = follow(written);
  const reached = facts.namedPaths.find((path) =>
    follow(path).some((each) => directories.some((directory) => under(each, directory))),
  );
  return reached === undefined ? null : `it reaches ${reached}, under ${denial.under}`;
}

/** A rule whose `tool_call` point names a denial, as the hook reads rules in force. */
export interface KnowledgeRuleCallDenialRule {
  ruleId: string;
  title: string | null;
  enforcement?: { points: readonly { point: string; check: string }[] } | null;
}

/**
 * The first rule, in the order given, whose `tool_call` denial refuses the call, with what the
 * call does that breaks it; null when none does.
 */
export function knowledgeRuleCallRefusal(
  rules: readonly KnowledgeRuleCallDenialRule[],
  facts: KnowledgeRuleCallFacts,
): { ruleId: string; title: string | null; check: string; breach: string } | null {
  for (const rule of rules)
    for (const point of rule.enforcement?.points ?? []) {
      if (point.point !== "tool_call") continue;
      const denial = knowledgeRuleCallDenial(point.check);
      if (denial === null || denial === "invalid") continue;
      const breach = knowledgeRuleCallBreach(denial, facts);
      if (breach !== null)
        return { ruleId: rule.ruleId, title: rule.title, check: point.check, breach };
    }
  return null;
}

/** The deny reason the model reads: the rule, what the call did, and that it did not run. */
export function knowledgeRuleCallRefusalText(
  refusal: NonNullable<ReturnType<typeof knowledgeRuleCallRefusal>>,
  recorded: boolean,
): string {
  return [
    `Refused by owner rule ${refusal.ruleId}${refusal.title === null ? "" : ` (${refusal.title})`}: ${refusal.breach}.`,
    `The call did not run (${refusal.check}).`,
    recorded
      ? "Lervo recorded the refusal as this rule's tool_call result."
      : "Lervo could not record the refusal; the call was refused all the same.",
  ].join(" ");
}
