// What a shell statement does for knowledge delivery, the same for every provider whose session
// runs POSIX shell commands: the command's own words, and the consequential action it runs.
import type { KnowledgeToolAction, KnowledgeToolCall } from "./knowledge-delivery-reading.js";

/**
 * A statement's command and its words, without leading variable assignments or redirections:
 * a redirection's file is written or fed in, never an operand the command reads.
 */
export function shellCommandWords(statement: readonly string[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < statement.length; at += 1) {
    const redirect = /^\d*(?:&>>|&>|>>|>\||>&|>|<<<|<<-|<<|<)(.*)$/u.exec(statement[at]!);
    if (redirect === null) words.push(statement[at]!);
    else if (redirect[1] === "") at += 1;
  }
  let first = 0;
  while (first < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(words[first]!)) first += 1;
  return words.slice(first);
}

/** `git`'s global options whose value is the next word. */
const TAKES_VALUE = new Set(["-C", "-c", "--config-env", "--git-dir", "--work-tree"]);

/**
 * `git`'s subcommand after its global options, such as `-C <dir>` and `-c <name>=<value>`, and
 * where it stands in the words.
 */
function gitSubcommand(words: readonly string[]): { name: string; at: number } | undefined {
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-")) return { name: word, at };
  }
  return undefined;
}

/** A global option's value that sets `core.hooksPath`, whose key Git reads in any case. */
const HOOKS_PATH = /^core\.hookspath=/iu;

/**
 * Whether a `git push` tells Git to run no hook (ADR-0704): `--no-verify`, or an abbreviation Git
 * takes for it, when no later `--verify` turns it back on, or a global `-c core.hooksPath=<dir>`
 * or `--config-env` of it that points Git at other hooks. Words after `--` are refspecs, and
 * `--no-ver` and shorter are ambiguous with `--no-verbose`, so Git refuses them.
 */
function pushSkipsHooks(words: readonly string[], subcommandAt: number): boolean {
  for (let at = 1; at < subcommandAt; at += 1) {
    const word = words[at]!;
    const setting =
      word === "-c" || word === "--config-env"
        ? words[at + 1]!
        : word.startsWith("--config-env=")
          ? word.slice("--config-env=".length)
          : null;
    if (setting !== null && HOOKS_PATH.test(setting)) return true;
    if (TAKES_VALUE.has(word)) at += 1;
  }
  let skips = false;
  for (const word of words.slice(subcommandAt + 1)) {
    if (word === "--") break;
    if (/^--no-veri(?:f|fy)?$/u.test(word)) skips = true;
    else if (/^--veri(?:f|fy)?$/u.test(word)) skips = false;
  }
  return skips;
}

/** `gh pr merge`'s options whose value is the next word. */
const MERGE_TAKES_VALUE = new Set([
  "-b",
  "--body",
  "-F",
  "--body-file",
  "-t",
  "--subject",
  "-A",
  "--author-email",
  "--match-head-commit",
  "-R",
  "--repo",
]);

/**
 * What a `gh pr merge` names (ADR-0712): the pull request number, given as `123`, `#123`, or a
 * pull request URL, or else the branch as written (ADR-0725), and the repository `--repo` or `-R`
 * names, as written. No argument names neither. Whether the repository is the checkout's is for
 * the caller to judge.
 */
function mergeTarget(words: readonly string[]): {
  pullRequest?: number;
  branch?: string;
  repository?: string;
} {
  let repository: string | undefined;
  let named: string | undefined;
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-R" || word === "--repo") repository = words[at + 1];
    else if (word.startsWith("--repo=")) repository = word.slice("--repo=".length);
    if (MERGE_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-") && named === undefined) named = word;
  }
  const number =
    /^#?(\d{1,9})$/u.exec(named ?? "") ?? /\/pull\/(\d{1,9})(?:[/?#]|$)/u.exec(named ?? "");
  return {
    ...(number === null ? {} : { pullRequest: Number(number[1]) }),
    ...(number === null && named !== undefined ? { branch: named } : {}),
    ...(repository === undefined ? {} : { repository }),
  };
}

/** `gh api`'s options whose value is the next word. */
const API_TAKES_VALUE = new Set([
  "-X",
  "--method",
  "-H",
  "--header",
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "--input",
  "-q",
  "--jq",
  "-t",
  "--template",
  "--hostname",
  "--cache",
  "-p",
  "--preview",
]);
const API_FIELDS = new Set(["-f", "--raw-field", "-F", "--field", "--input"]);
const PULL_MERGE =
  /^(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?(?:repos\/([^/]+\/[^/]+)\/)?pulls\/(\d{1,9})\/merge\/?(?:[?#].*)?$/u;

/**
 * A `gh api` call that merges a pull request (ADR-0725): a request to `…/pulls/<number>/merge`
 * whose method is not `GET`, or a GraphQL `mergePullRequest` mutation. `gh api` sends `GET`
 * unless a method is named or a field is given. The repository is the one the path names, unless
 * it is written with `{owner}/{repo}` placeholders, which name the checkout's own.
 */
function apiMerge(
  words: readonly string[],
): { pullRequest?: number; repository?: string; targetUnknown?: true } | null {
  let method: string | undefined;
  let fields = false;
  let endpoint: string | undefined;
  for (let at = 2; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "-X" || word === "--method") method = words[at + 1];
    else if (word.startsWith("--method=")) method = word.slice("--method=".length);
    else if (/^-X[A-Za-z]+$/u.test(word)) method = word.slice(2);
    if (API_FIELDS.has(word) || /^--(?:raw-)?field=/u.test(word)) fields = true;
    if (API_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-") && endpoint === undefined) endpoint = word;
  }
  // A GraphQL merge names its pull request by node ID, which Git cannot read, so its target is
  // unknown and a hold that needs it refuses the merge.
  if (endpoint === "graphql")
    return words.some((word) => /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/u.test(word))
      ? { targetUnknown: true }
      : null;
  const target = PULL_MERGE.exec(endpoint ?? "");
  if (target === null || (method ?? (fields ? "POST" : "GET")).toUpperCase() === "GET") return null;
  return {
    pullRequest: Number(target[2]),
    ...(target[1] === undefined || target[1].includes("{") ? {} : { repository: target[1] }),
  };
}

/** The options of `gh pr create` and `gh pr edit` whose value is the label list they add. */
const LABEL_OPTIONS: Readonly<Record<string, readonly string[]>> = {
  create: ["--label", "-l"],
  edit: ["--add-label"],
};

/**
 * Whether a `gh pr create` or `gh pr edit` adds the `release` label, which starts a release in this
 * repository (CLI version management): `--label release`, `-l release`, `--label=release`, or
 * `--add-label release` on an edit, alone or in a comma-separated list.
 */
function addsReleaseLabel(words: readonly string[], subcommand: string): boolean {
  const options = LABEL_OPTIONS[subcommand] ?? [];
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") break;
    const inline = options
      .filter((option) => option.startsWith("--"))
      .find((option) => word.startsWith(`${option}=`));
    const value =
      inline !== undefined
        ? word.slice(inline.length + 1)
        : options.includes(word)
          ? words[at + 1]
          : undefined;
    if (value?.split(",").some((label) => label.trim() === "release") === true) return true;
  }
  return false;
}

/**
 * `gh workflow run`'s options whose value is the next word. `--json` takes none: it reads the
 * inputs from standard input.
 */
const WORKFLOW_TAKES_VALUE = new Set([
  "-f",
  "--raw-field",
  "-F",
  "--field",
  "-r",
  "--ref",
  "-R",
  "--repo",
]);

/**
 * Whether a `gh workflow run` runs a release workflow: the workflow it names is a file named
 * `release-*.yml` or `*-release.yml`, as this repository names the workflows that publish.
 */
function runsReleaseWorkflow(words: readonly string[]): boolean {
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (WORKFLOW_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-")) {
      const file = word.split("/").at(-1)!;
      return /^release-.+\.ya?ml$/u.test(file) || /^.+-release\.ya?ml$/u.test(file);
    }
  }
  return false;
}

/** `git tag`'s options that list, delete, or verify tags instead of making one. */
const TAG_READS =
  /^(?:-l|--list|-d|--delete|-v|--verify|-n\d*|--contains|--no-contains|--merged|--no-merged|--points-at|--column|--sort|--format)(?:=.*)?$/u;
/** `git tag`'s options whose value is the next word. */
const TAG_TAKES_VALUE = new Set([
  "-m",
  "--message",
  "-F",
  "--file",
  "-u",
  "--local-user",
  "--cleanup",
]);

/** Whether a `git tag` names a new tag, rather than listing, deleting, or verifying tags. */
function makesTag(words: readonly string[], subcommandAt: number): boolean {
  let named = false;
  for (let at = subcommandAt + 1; at < words.length; at += 1) {
    const word = words[at]!;
    if (TAG_READS.test(word)) return false;
    if (TAG_TAKES_VALUE.has(word)) at += 1;
    else if (!word.startsWith("-")) named = true;
  }
  return named;
}

/** Whether a `lervo work done` records a review verdict: `--approve`, or `--problem` with findings. */
function recordsVerdict(words: readonly string[]): boolean {
  return words
    .slice(3)
    .some((word) => word === "--approve" || word === "--problem" || word.startsWith("--problem="));
}

const action = (name: KnowledgeToolAction): ShellConsequentialAction => ({
  kind: "action",
  action: name,
});

type ShellConsequentialAction = Extract<KnowledgeToolCall, { kind: "action" }>;

/**
 * The consequential actions a statement runs, in the order delivery brings their rules (ADR-0729):
 * `git commit`, `git push`, `gh pr merge`, a claim, a pull request opened or edited, a review, a
 * release started, and work handed to another agent. One statement can run two: a pull request
 * opened with the `release` label is both `pull_request` and `release`. Commands that only read,
 * such as `gh pr view`, `git tag -l`, or a package script named after a release, run none.
 */
export function shellConsequentialActions(words: readonly string[]): ShellConsequentialAction[] {
  const [command, first, second] = words;
  if (command === "git") {
    const subcommand = gitSubcommand(words);
    if (subcommand?.name === "commit") return [action("commit")];
    if (subcommand?.name === "push")
      return [
        pushSkipsHooks(words, subcommand.at)
          ? { kind: "action", action: "push", hooksSkipped: true }
          : { kind: "action", action: "push" },
      ];
    if (subcommand?.name === "tag" && makesTag(words, subcommand.at)) return [action("release")];
    return [];
  }
  if (command === "gh") {
    if (first === "pr" && second === "merge")
      return [{ kind: "action", action: "merge", ...mergeTarget(words) }];
    if (first === "api") {
      const merged = apiMerge(words);
      return merged === null ? [] : [{ kind: "action", action: "merge", ...merged }];
    }
    if (first === "pr" && (second === "create" || second === "edit"))
      return addsReleaseLabel(words, second)
        ? [action("pull_request"), action("release")]
        : [action("pull_request")];
    if (first === "pr" && (second === "review" || second === "comment")) return [action("review")];
    if (first === "release" && second === "create") return [action("release")];
    if (first === "workflow" && second === "run" && runsReleaseWorkflow(words))
      return [action("release")];
    return [];
  }
  if (command === "lervo") {
    if (first === "assignment" && second === "claim") return [action("claim")];
    if (first === "work" && second === "done" && recordsVerdict(words)) return [action("review")];
    if (first === "work" && (second === "assign" || second === "ask" || second === "return"))
      return [action("assign")];
    if (first === "workspace" && second === "start") return [action("assign")];
  }
  return [];
}
