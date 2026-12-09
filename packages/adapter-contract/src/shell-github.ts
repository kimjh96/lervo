// What a `gh` command runs, read from its words alone: the command and subcommand past the options
// `gh` reads before them, the title a `gh pr create` or `gh pr edit` sets (ADR-0743), whether it
// only reads, which files its operands may name, and whether its words can be read at all
// (ADR-0761). A `gh api` request is read in `shell-github-api.ts`. Nothing here runs `gh` or reads
// the network.
import { apiReads, apiTargetUnseen } from "./shell-github-api.js";

/** An expansion: text the shell fills in that Lervo does not see. */
const EXPANSION = /[$`]/u;

/**
 * `gh`'s own commands, by the name it documents, and `co`, its shipped alias for `pr checkout`;
 * another first word is an alias or an extension, which Lervo cannot read.
 */
const GH_COMMANDS = new Set(
  "agent-task alias api attestation auth browse cache co codespace completion config copilot extension gist gpg-key help issue label org pr preview project release repo ruleset run search secret ssh-key status variable version workflow".split(
    " ",
  ),
);

/** The other names `gh` ships for its commands, each with the command it runs. */
const GH_COMMAND_ALIASES: ReadonlyMap<string, string> = new Map([
  ["agent", "agent-task"],
  ["agents", "agent-task"],
  ["agent-tasks", "agent-task"],
  ["at", "attestation"],
  ["cs", "codespace"],
  ["ext", "extension"],
  ["extensions", "extension"],
  ["rs", "ruleset"],
]);

/** The command a `gh` statement runs, by the name `gh` documents it under, so each name reads alike. */
function ghCommand(words: readonly string[]): string {
  const word = words[1] ?? "";
  return GH_COMMAND_ALIASES.get(word) ?? word;
}

/** `gh`'s commands that have no subcommand, so the word after one is its operand. */
const GH_LEAF_COMMANDS = new Set("api browse co completion copilot help status version".split(" "));

/** `gh`'s options that take the next word, as `gh -R owner/repo pr view` writes one. */
const GH_TAKES_VALUE = new Set(["-R", "--repo", "--hostname"]);

/**
 * Whether `word` is an option Lervo knows the shape of where `gh` reads one before its command
 * or subcommand: `-R`, `--repo`, and `--hostname`, which take the next word unless joined to it,
 * and `--help` and `--version`, which take none. `gh`'s parser takes the next word as the value of
 * any other option written there unless it knows the option takes none, so with another option
 * Lervo cannot tell which word is the command.
 */
function ghKnownOption(word: string): boolean {
  return GH_TAKES_VALUE.has(word) || /^(?:--(?:repo|hostname|help|version)(?:=|$)|-R.)/u.test(word);
}

/** Whether `word` is an option, `--` included, whose shape Lervo does not know (`ghKnownOption`). */
function ghUnknownOption(word: string | undefined): boolean {
  return word?.startsWith("-") === true && !ghKnownOption(word);
}

/**
 * `gh`'s words with the options written before its command and its subcommand moved after them,
 * where `gh` reads them too: `gh -R o/r pr review 1` and `gh pr -R o/r review 1` run `gh pr review
 * 1 -R o/r`, and `gh cs --help=false ssh` runs `gh cs ssh`. An option whose shape Lervo does not
 * know stays where it is and takes a slot, so `ghUnreadable` reads the statement as hidden. Moving
 * a known option past the operand of a command with no subcommand (`gh api`) changes nothing
 * Lervo reads, since only options move and every other word keeps its order.
 */
export function ghOptionsLast(words: readonly string[]): string[] {
  const kept = [words[0]!];
  const options: string[] = [];
  let at = 1;
  for (; at < words.length && kept.length < 3; at += 1) {
    const word = words[at]!;
    if (!ghKnownOption(word)) kept.push(word);
    else {
      options.push(word);
      if (GH_TAKES_VALUE.has(word) && at + 1 < words.length) options.push(words[(at += 1)]!);
    }
  }
  return [...kept, ...words.slice(at), ...options];
}

/** The `gh agent-task` subcommands that only read; another one starts an agent. */
const AGENT_TASK_READS = new Set(["list", "view"]);

/**
 * The `gh` subcommands that hand their words to a program Lervo does not read: `codespace ssh`
 * and `codespace cp` pass them to `ssh` and `scp`, whose options such as `-o ProxyCommand=` run
 * local commands and whose remote shell runs a command or, with `cp -e`, expands a path; and
 * `extension exec` runs an extension, as `gh <extension>` does.
 */
const GH_RUNS_UNREAD: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["codespace", new Set(["ssh", "cp"])],
  ["extension", new Set(["exec"])],
]);

/**
 * The `gh` subcommands that pass the words after `--` to `git clone` as its options: `repo
 * clone`, `gist clone`, and `repo fork` when it clones.
 */
export function ghCloneFlags(words: readonly string[]): string[] | null {
  const command = ghCommand(words);
  const clones =
    (command === "repo" && words[2] === "clone") ||
    (command === "gist" && words[2] === "clone") ||
    (command === "repo" && words[2] === "fork" && repoClones(words));
  const end = words.indexOf("--");
  return clones && end !== -1 ? words.slice(end + 1) : null;
}

/** `gh` commands that only read, by command, with the subcommands that do; none posts or edits. */
const GH_READS = new Map<string, ReadonlySet<string> | "any">([
  ["pr", new Set(["view", "list", "diff", "checks", "status"])],
  ["issue", new Set(["view", "list", "status"])],
  ["run", new Set(["view", "list"])],
  ["repo", new Set(["view", "list"])],
  ["release", new Set(["view", "list"])],
  ["workflow", new Set(["view", "list"])],
  ["search", "any"],
  ["status", "any"],
]);

/**
 * Whether one statement's words, program first and options after the command, are a `gh` read
 * (ADR-0761): it posts, edits, and writes no file but its output.
 */
export function ghReads(words: readonly string[]): boolean {
  if (words[0] !== "gh") return false;
  if (words[1] === "api") return apiReads(words);
  const reads = GH_READS.get(words[1] ?? "");
  return reads === "any" || reads?.has(words[2] ?? "") === true;
}

/**
 * The `gh` commands with subcommands that write local files, each with its other subcommands,
 * whose operands are names: they send to or read from GitHub, or, as `pr checkout`, `issue
 * develop`, and gh's shipped alias `co` for `pr checkout` do, write only the repository's own
 * files, as `git checkout` does, under a branch they name. The ones left out write files their
 * operands may name: `repo clone`; `repo fork` and `repo create` when they clone
 * (`repoClones`); `gist clone`; `release`, `run`, and `attestation` `download`; `codespace cp`;
 * `extension` `create`, `install`, and `upgrade`; and what runs a program Lervo does not read
 * (`GH_RUNS_UNREAD`): `codespace ssh`, whose `ssh -E` writes a log file, and `extension exec`.
 */
const GH_NAME_ONLY: ReadonlyMap<string, string> = new Map([
  [
    "repo",
    "archive autolink delete deploy-key edit gitignore license list rename set-default sync unarchive view",
  ],
  ["gist", "create delete edit list rename view"],
  ["release", "create delete delete-asset edit list upload verify verify-asset view"],
  ["run", "cancel delete list rerun view watch"],
  ["attestation", "trusted-root verify"],
  ["codespace", "code create delete edit jupyter list logs ports rebuild stop view"],
  ["extension", "browse list remove search"],
  [
    "pr",
    "checkout checks close comment create diff edit list lock merge ready reopen review revert status unlock update-branch view",
  ],
  [
    "issue",
    "close comment create delete develop edit list lock pin reopen status transfer unlock unpin view",
  ],
]);

/** A `--clone` or `-c` that tells `gh` not to clone: a value `strconv.ParseBool` reads as false. */
const NO_CLONE = /^(?:--clone|-c)=(?:0|f|F|false|FALSE|False)$/u;

/**
 * Whether a `gh repo fork` or `gh repo create` clones the repository into a directory its operands
 * may name, as the last `--clone`, or `-c` for `create`, before `--` says; neither clones without
 * one when no terminal asks. A `-c` joined to another option, `-cd x`, is `-c`.
 */
function repoClones(words: readonly string[]): boolean {
  const end = words.indexOf("--");
  const said = words
    .slice(3, end === -1 ? undefined : end)
    .filter(
      (word) => /^--clone(?:=|$)/u.test(word) || (words[2] === "create" && /^-c/u.test(word)),
    );
  const last = said.at(-1);
  return last !== undefined && !NO_CLONE.test(last);
}

/**
 * Whether a `gh` statement's operands, program first and options after the command, may name
 * files it writes (ADR-0761): an alias or an extension, which Lervo cannot read; `copilot`, which
 * runs an agent that may write any file; a subcommand that writes local files its operands may
 * name, such as `gh repo clone o/r x` or `gh release download -O ./x`; and a subcommand Lervo
 * does not know of a command that has one. Every other `gh` command's operands are names:
 * `gh repo edit o/r`, `gh api repos/o/r`, `gh pr checkout 1 -b x`.
 */
export function ghWritesOperands(words: readonly string[]): boolean {
  const command = ghCommand(words);
  if (!GH_COMMANDS.has(command) || command === "copilot") return true;
  if (command === "repo" && (words[2] === "fork" || words[2] === "create"))
    return repoClones(words);
  const names = GH_NAME_ONLY.get(command);
  return names !== undefined && !names.split(" ").includes(words[2] ?? "");
}

/**
 * The title a `gh pr create` or `gh pr edit` sets with `--title`, `-t`, `-t<title>`, or
 * `--title=`, the last one when it is given twice, or null when it sets none. Words after `--`
 * are not read.
 */
export function pullRequestTitle(words: readonly string[]): string | null {
  let title: string | null = null;
  for (let at = 3; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--") break;
    if ((word === "--title" || word === "-t") && words[at + 1] !== undefined) {
      title = words[at + 1]!;
      at += 1;
    } else if (word.startsWith("--title=")) title = word.slice("--title=".length);
    else if (/^-t./u.test(word)) title = word.slice(2);
  }
  return title;
}

/**
 * A `gh` command Lervo cannot read: one whose command or subcommand is an expansion, which could
 * be `pr review`, or a `gh api` call whose target it cannot see, is hidden; an alias or an
 * extension is unread, and so is a command that hands an agent work in words, which then runs
 * what Lervo never sees: `gh copilot`, which runs the Copilot CLI agent, and an `agent-task`
 * other than a read, which starts the Copilot coding agent on a pull request it titles; and so is
 * a subcommand that hands its words to a program Lervo does not read (`GH_RUNS_UNREAD`). An option
 * whose shape Lervo does not know left before the command or subcommand (`ghOptionsLast`) hides
 * which one runs. Null for a `gh` command the actions read. `words` have their options last.
 */
export function ghUnreadable(words: readonly string[]): "hidden" | "unread" | null {
  if (EXPANSION.test(words[1] ?? "") || (words[1] !== "api" && EXPANSION.test(words[2] ?? "")))
    return "hidden";
  if (words[1] === "api") return apiTargetUnseen(words) ? "hidden" : null;
  const command = ghCommand(words);
  if (
    ghUnknownOption(words[1]) ||
    (GH_COMMANDS.has(command) && !GH_LEAF_COMMANDS.has(command) && ghUnknownOption(words[2]))
  )
    return "hidden";
  if (command === "copilot") return "unread";
  if (command === "agent-task" && !AGENT_TASK_READS.has(words[2] ?? "")) return "unread";
  if (GH_RUNS_UNREAD.get(command)?.has(words[2] ?? "") === true) return "unread";
  return /^[a-z]/u.test(command) && !GH_COMMANDS.has(command) ? "unread" : null;
}
