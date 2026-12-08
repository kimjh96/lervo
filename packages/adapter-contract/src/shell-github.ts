// What a `gh` command sends to GitHub, read from its words alone: the pull request a `gh api` call
// merges (ADR-0725), whether it posts a review or a comment, and the title a `gh pr create`,
// `gh pr edit`, or `gh api` call sets (ADR-0743), and whether its words can be read at all
// (ADR-0761). Nothing here runs `gh` or reads the network.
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
const API_HOST = String.raw`(?:https?:\/\/[^/]+(?:\/api\/v3)?)?\/?`;
const PULL_MERGE = new RegExp(
  String.raw`^${API_HOST}(?:repos\/([^/]+\/[^/]+)\/)?pulls\/(\d{1,9})\/merge\/?(?:[?#].*)?$`,
  "u",
);
/**
 * The REST endpoints that hold a pull request's reviews and comments: a review and its comments,
 * a review comment and its replies, and a conversation comment, which GitHub keeps as an issue
 * comment whether the number is an issue or a pull request.
 */
const REVIEW_OR_COMMENT = new RegExp(
  String.raw`^${API_HOST}(?:repos\/[^/]+\/[^/]+\/)?(?:pulls\/(?:\d{1,9}\/(?:reviews|comments)|comments)|issues\/(?:\d{1,9}\/)?comments)(?:[/?#].*)?$`,
  "u",
);
/** The GraphQL mutations that add or submit a review, a review comment, or a comment. */
const REVIEW_OR_COMMENT_MUTATION =
  /\b(?:addPullRequestReview|addPullRequestReviewComment|addPullRequestReviewThread|addPullRequestReviewThreadReply|submitPullRequestReview|updatePullRequestReview|updatePullRequestReviewComment|addComment|updateIssueComment)\b/u;

/**
 * The REST endpoints that create or edit a pull request, and an issue, whose title GitHub also
 * keeps as the title of the pull request with the same number.
 */
const PULL_OR_ISSUE = new RegExp(
  String.raw`^${API_HOST}(?:repos\/[^/]+\/[^/]+\/)?(pulls|issues)(?:\/(\d{1,9}))?\/?(?:[?#].*)?$`,
  "u",
);
/** The GraphQL mutations that set a pull request's title, or an issue's. */
const TITLE_MUTATION = /\b(?:createPullRequest|updatePullRequest|updateIssue)\b/u;

/** A `gh api` request: its endpoint and method. `gh api` sends `GET` unless a method is named or a field is given. */
function apiRequest(words: readonly string[]): { endpoint: string | undefined; method: string } {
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
  return { endpoint, method: (method ?? (fields ? "POST" : "GET")).toUpperCase() };
}

/** An expansion: text the shell fills in that Lervo does not see. */
const EXPANSION = /[$`]/u;

/**
 * Whether a `gh api` call's target is text Lervo cannot see (ADR-0761): a request other than `GET`
 * to an endpoint with an expansion in it, or a GraphQL call whose query is not written out, so
 * that it could post a review or comment Lervo cannot tell from the words. A query read from a
 * file (`-F query=@file`) is repository code, as a script file is.
 */
export function apiTargetUnseen(words: readonly string[]): boolean {
  const { endpoint, method } = apiRequest(words);
  if (endpoint === undefined) return false;
  if (endpoint !== "graphql") return method !== "GET" && EXPANSION.test(endpoint);
  if (words.some((word) => word === "--input" || word.startsWith("--input="))) return true;
  const queries = words.flatMap((word, at) => {
    const field = API_FIELDS.has(word)
      ? words[at + 1]
      : /^(?:--(?:raw-)?field=|-[fF])(.+)$/u.exec(word)?.[1];
    return field?.startsWith("query=") === true ? [field.slice("query=".length)] : [];
  });
  return queries.some(
    (query) => !query.startsWith("@") && (!query.includes("{") || /\$\(|`/u.test(query)),
  );
}

/**
 * A `gh api` call that merges a pull request (ADR-0725): a request to `…/pulls/<number>/merge`
 * whose method is not `GET`, or a GraphQL `mergePullRequest` mutation. The repository is the one
 * the path names, unless it is written with `{owner}/{repo}` placeholders, which name the
 * checkout's own.
 */
export function apiMerge(
  words: readonly string[],
): { pullRequest?: number; repository?: string; targetUnknown?: true } | null {
  const { endpoint, method } = apiRequest(words);
  // A GraphQL merge names its pull request by node ID, which Git cannot read, so its target is
  // unknown and a hold that needs it refuses the merge.
  if (endpoint === "graphql")
    return words.some((word) => /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/u.test(word))
      ? { targetUnknown: true }
      : null;
  const target = PULL_MERGE.exec(endpoint ?? "");
  if (target === null || method === "GET") return null;
  return {
    pullRequest: Number(target[2]),
    ...(target[1] === undefined || target[1].includes("{") ? {} : { repository: target[1] }),
  };
}

/**
 * Whether a `gh api` call posts a review or a comment to GitHub (ADR-0743, `3b62`): a request
 * other than `GET` or `DELETE` to a review or comment endpoint, or a GraphQL mutation that adds,
 * submits, or edits one.
 */
export function apiPostsReview(words: readonly string[]): boolean {
  const { endpoint, method } = apiRequest(words);
  if (endpoint === "graphql") return words.some((word) => REVIEW_OR_COMMENT_MUTATION.test(word));
  return method !== "GET" && method !== "DELETE" && REVIEW_OR_COMMENT.test(endpoint ?? "");
}

/**
 * Whether a `gh api` call only reads (ADR-0761): a `GET` to an endpoint written out, never a
 * GraphQL call, which could hold a mutation, and never one with a field or `--input`, which
 * `gh api` sends as a `POST` unless a method is named.
 */
export function apiReads(words: readonly string[]): boolean {
  const { endpoint, method } = apiRequest(words);
  return (
    endpoint !== undefined &&
    endpoint !== "graphql" &&
    method === "GET" &&
    !EXPANSION.test(endpoint)
  );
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
 * The `title` field a `gh api` call sends, and whether it is read from a file (`-F title=@file`);
 * `input` when the body comes from `--input`, whose fields Lervo does not read.
 */
function apiTitleField(
  words: readonly string[],
): { value: string; fromFile: boolean } | "input" | undefined {
  let title: { value: string; fromFile: boolean } | undefined;
  for (let at = 2; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === "--input" || word.startsWith("--input=")) return "input";
    const typed = /^(?:-F|--field)(?:=|$)|^-F./u.test(word);
    let field: string | undefined;
    if (["-f", "--raw-field", "-F", "--field"].includes(word)) field = words[(at += 1)];
    else if (/^--(?:raw-)?field=/u.test(word)) field = word.slice(word.indexOf("=") + 1);
    else if (/^-[fF]./u.test(word)) field = word.slice(2);
    else if (API_TAKES_VALUE.has(word)) at += 1;
    if (field?.startsWith("title=") === true) {
      const value = field.slice("title=".length);
      title = { value, fromFile: typed && value.startsWith("@") };
    }
  }
  return title;
}

/**
 * The title a `gh api` call sets on a pull request (ADR-0743, `045d`): the `title` field of a
 * request other than `GET` or `DELETE` that creates or edits a pull request, or edits an issue,
 * which may be one. Unknown when Lervo cannot read it: a body from `--input` or a file, a value
 * with an expansion, a GraphQL mutation that sets one, or a pull request created without the
 * field, which takes its title from elsewhere. Null when the call sets no title.
 */
export function apiPullRequestTitle(
  words: readonly string[],
): { title: string } | { titleUnknown: true } | null {
  const { endpoint, method } = apiRequest(words);
  if (endpoint === "graphql")
    return words.some((word) => TITLE_MUTATION.test(word)) ? { titleUnknown: true } : null;
  const target = PULL_OR_ISSUE.exec(endpoint ?? "");
  if (target === null || method === "GET" || method === "DELETE") return null;
  const creates = target[2] === undefined;
  if (target[1] === "issues" && creates) return null;
  const field = apiTitleField(words);
  if (field === "input") return { titleUnknown: true };
  if (field === undefined) return target[1] === "pulls" && creates ? { titleUnknown: true } : null;
  return field.fromFile || /[$`]/u.test(field.value)
    ? { titleUnknown: true }
    : { title: field.value };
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
 * a subcommand that hands its words to a program Lervo does not read (`GH_RUNS_UNREAD`). Null for
 * a `gh` command the actions read.
 */
export function ghUnreadable(words: readonly string[]): "hidden" | "unread" | null {
  if (EXPANSION.test(words[1] ?? "") || (words[1] !== "api" && EXPANSION.test(words[2] ?? "")))
    return "hidden";
  if (words[1] === "api") return apiTargetUnseen(words) ? "hidden" : null;
  const command = ghCommand(words);
  if (command === "copilot") return "unread";
  if (command === "agent-task" && !AGENT_TASK_READS.has(words[2] ?? "")) return "unread";
  if (GH_RUNS_UNREAD.get(command)?.has(words[2] ?? "") === true) return "unread";
  return /^[a-z]/u.test(command) && !GH_COMMANDS.has(command) ? "unread" : null;
}
