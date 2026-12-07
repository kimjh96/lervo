// ADR-0743, the `tool_call` point: a check Lervo runs on the call itself, at the pre-tool hook,
// that refuses it before it runs. A rule's profile names one by its exact check text, as a `ci`
// point names a workflow job; any other `tool_call` check only delivers the rule, and the turn
// judge reads that turn. Nothing here reads files, the store, or the clock.
import { isAbsolute, relative, sep } from "node:path";

/** The denials Lervo implements, each named in a profile as `deny <name>[ <argument>]`. */
export const KNOWLEDGE_RULE_CALL_DENIALS = ["github_review", "pull_request_title", "path"] as const;
export type KnowledgeRuleCallDenialName = (typeof KNOWLEDGE_RULE_CALL_DENIALS)[number];

export type KnowledgeRuleCallDenial =
  /** A review or comment posted to GitHub instead of a Lervo work record. */
  | { name: "github_review" }
  /** A pull request title that is not a Conventional Commits header. */
  | { name: "pull_request_title" }
  /** A call that runs in, or names, a path under `under`, written absolute or from `~`. */
  | { name: "path"; under: string };

const DENIAL = /^deny (github_review|pull_request_title)$/u;
const PATH_DENIAL = /^deny path (~|~\/\S*|\/\S*)$/u;

/**
 * The denial a `tool_call` check names, null for a check that only delivers the rule, or
 * `invalid` for one written as a denial Lervo does not implement, which a profile refuses.
 */
export function knowledgeRuleCallDenial(check: string): KnowledgeRuleCallDenial | null | "invalid" {
  if (!check.startsWith("deny ")) return null;
  const named = DENIAL.exec(check);
  if (named !== null) return { name: named[1] as "github_review" | "pull_request_title" };
  const path = PATH_DENIAL.exec(check);
  if (path === null) return "invalid";
  return { name: "path", under: path[1]!.replace(/(?<=.)\/+$/u, "") };
}

/** What the hook knows of one tool call: its classified actions and every path it reaches. */
export interface KnowledgeRuleCallFacts {
  /** The call's actions, or null when the provider's reading could not classify the call. */
  actions:
    readonly { action: string; githubPost?: true; title?: string; titleUnknown?: true }[] | null;
  /**
   * Code the call runs that the provider's reading cannot see, or text it cannot read as
   * statements that names GitHub (`githubUnread`), or null: a GitHub denial refuses it, since it
   * cannot tell what the code sends there.
   */
  githubUnread: string | null;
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

/** `@commitlint/config-conventional`'s types, which the commit convention extends. */
const CONVENTIONAL_TYPES = new Set([
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
]);
const HEADER = /^([a-z]+)(?:\(([a-z0-9]+(?:-[a-z0-9]+)*)\))?!?: (\S.*)$/u;
const MAXIMUM_HEADER_CHARACTERS = 100;

/**
 * Why `title` is not a Conventional Commits header as the commit convention reads one, or null
 * when it is: a known type, an optional kebab-case scope, an optional `!`, `: `, and a subject
 * that does not start with a capital or end with a period, in at most 100 characters. A scope the
 * repository does not list is left to its title job.
 */
export function conventionalTitleProblem(title: string): string | null {
  if (title.length > MAXIMUM_HEADER_CHARACTERS)
    return `it is longer than ${MAXIMUM_HEADER_CHARACTERS} characters`;
  const header = HEADER.exec(title);
  if (header === null) return "it is not `type(scope): subject` or `type: subject`";
  if (!CONVENTIONAL_TYPES.has(header[1]!))
    return `\`${header[1]}\` is not a type: use one of ${[...CONVENTIONAL_TYPES].join(", ")}`;
  if (/^\p{Lu}/u.test(header[3]!)) return "its subject starts with a capital letter";
  if (header[3]!.endsWith(".")) return "its subject ends with a period";
  return null;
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

/** The unread text a refusal quotes: on one line, cut to 120 characters. */
function excerpt(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

type CallActions = NonNullable<KnowledgeRuleCallFacts["actions"]>;

function githubReviewBreach(actions: CallActions): string | null {
  return actions.some((action) => action.action === "review" && action.githubPost === true)
    ? "it posts a review or comment to GitHub; record the review in the Lervo work record with `lervo work done --approve` or `--problem` instead"
    : null;
}

function pullRequestTitleBreach(actions: CallActions): string | null {
  for (const action of actions) {
    if (action.action !== "pull_request") continue;
    if (action.titleUnknown === true)
      return "it sets a pull request title Lervo cannot read, such as one from `--fill`, a file, or an expansion; pass the title with `--title`";
    if (action.title === undefined) continue;
    const problem = conventionalTitleProblem(action.title);
    if (problem !== null)
      return `the pull request title is not a Conventional Commits header: ${problem}`;
  }
  return null;
}

/**
 * What the call does that `denial` refuses, or null when it does nothing the denial covers. A call
 * the provider's reading could not read is refused with that reason, never let pass unchecked.
 */
export function knowledgeRuleCallBreach(
  denial: KnowledgeRuleCallDenial,
  facts: KnowledgeRuleCallFacts,
): string | null {
  if (denial.name !== "path") {
    if (facts.actions === null)
      return "Lervo could not classify the call, so it cannot tell what it sends to GitHub";
    const breach =
      denial.name === "github_review"
        ? githubReviewBreach(facts.actions)
        : pullRequestTitleBreach(facts.actions);
    if (breach !== null || facts.githubUnread === null) return breach;
    return `it runs code Lervo cannot read that could reach GitHub (\`${excerpt(facts.githubUnread)}\`), so Lervo cannot tell what it sends there; run the \`gh\` command itself`;
  }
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
