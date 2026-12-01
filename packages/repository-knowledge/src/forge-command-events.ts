/**
 * The forge events a Lervo session's own shell command made (ADR-0696 part 2, "Where Lervo learns
 * of them"): a pull request merged, closed, reviewed, or commented on with `gh pr` or a `gh api`
 * POST, and a release tag pushed with `git push`, wherever the command sits in the line: after
 * `&&`, `;`, or `||`, inside `if` or a subshell, or behind a runner such as `timeout`. The
 * session's tool hooks read the command the provider runs; decoded tool activity carries no input
 * and is not a source. A command is read only when it is exact:
 * an unknown option, an expanded operand, or a directory change that hides which repository it
 * acted on yields no event rather than a guess. What an event means for a wait, and whether the
 * forge confirms it, is decided after this, never here.
 */
import { ghApiComment, ghApiReadsOnly } from "./gh-api-command.js";
import { invokedWords } from "./shell-command-prefix.js";
import { shellSimpleCommands, type ShellWord } from "./shell-simple-commands.js";

/** The wait events a session's own command can make; CI and answers come from elsewhere. */
export type ObservedForgeEventName =
  "pr_merged" | "pr_closed" | "review_commented" | "tag_published";

/**
 * What the command acted on: a pull request by number, which is an anchor as the check takes it;
 * a pull request named by its branch, or by none (the checkout's current branch), which only the
 * forge resolves; or a tag, which the check reads in the session's checkout.
 */
export type ObservedForgeTarget =
  | { readonly kind: "pull_request"; readonly repository: string; readonly number: number }
  | {
      readonly kind: "pull_request_of_branch";
      readonly repository: string;
      readonly branch: string | null;
    }
  | { readonly kind: "tag"; readonly name: string };

export interface ObservedForgeEvent {
  readonly event: ObservedForgeEventName;
  readonly target: ObservedForgeTarget;
  /**
   * The agent whose session ran the command, from that session's launch record, or null for a
   * session Lervo did not launch. Never the process environment of whoever reads the hook.
   */
  readonly agentId: string | null;
  readonly occurredAt: string;
}

export interface ForgeCommandContext {
  /** The checkout's forge repository as `owner/name`, or null when it has none. */
  readonly repository: string | null;
  readonly agentId: string | null;
  readonly occurredAt: string;
}

/** The most events one command line yields. */
const EVENT_LIMIT = 16;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const PULL_REQUEST_URL =
  /^https?:\/\/[^/\s]+\/([\w.-]+)\/([\w.-]+)\/pull\/(\d{1,7})(?:[/?#]\S*)?$/u;
const PULL_REQUEST_NUMBER = /^#?(\d{1,7})$/u;
const BRANCH = /^[\w./:-]{1,255}$/u;
const RELEASE_TAG = /^v\d[\w.-]{0,126}$/u;
const DIRECTORY_CHANGES = new Set(["cd", "pushd", "popd"]);

interface Options {
  /** Options that take the next word, or an attached `=value`, as their value. */
  readonly values: ReadonlySet<string>;
  readonly flags: ReadonlySet<string>;
}

const REPOSITORY_OPTIONS = ["-R", "--repo"];
const BODY_OPTIONS = ["-b", "--body", "-F", "--body-file"];
const GH_PR: Readonly<Record<"merge" | "close" | "review" | "comment", Options>> = {
  merge: {
    values: new Set([
      ...REPOSITORY_OPTIONS,
      ...BODY_OPTIONS,
      "-t",
      "--subject",
      "-A",
      "--author-email",
      "--match-head-commit",
    ]),
    flags: new Set([
      "--admin",
      "--auto",
      "-d",
      "--delete-branch",
      "--disable-auto",
      "-m",
      "--merge",
      "-r",
      "--rebase",
      "-s",
      "--squash",
    ]),
  },
  close: {
    values: new Set([...REPOSITORY_OPTIONS, "-c", "--comment"]),
    flags: new Set(["-d", "--delete-branch"]),
  },
  review: {
    values: new Set([...REPOSITORY_OPTIONS, ...BODY_OPTIONS]),
    flags: new Set(["-a", "--approve", "-c", "--comment", "-r", "--request-changes"]),
  },
  comment: {
    values: new Set([...REPOSITORY_OPTIONS, ...BODY_OPTIONS]),
    flags: new Set([
      "-e",
      "--editor",
      "-w",
      "--web",
      "--edit-last",
      "--delete-last",
      "--create-if-none",
      "--yes",
    ]),
  },
};

/** `git` options before the subcommand that keep it in the session's checkout. */
const GIT_GLOBAL: Options = {
  values: new Set(["-c"]),
  flags: new Set(["--no-pager", "-P", "--paginate", "--no-optional-locks"]),
};
const GIT_PUSH: Options = {
  values: new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]),
  flags: new Set([
    ...["-f", "--force", "-u", "--set-upstream", "--atomic", "--no-atomic"],
    ...["--verify", "--no-verify", "-q", "--quiet", "-v", "--verbose", "--progress"],
    ...["--no-progress", "--porcelain", "--thin", "--no-thin", "--force-with-lease"],
    ...["--no-force-with-lease", "--force-if-includes", "--no-force-if-includes", "--signed"],
    ...["--no-signed", "-4", "--ipv4", "-6", "--ipv6", "--follow-tags", "--no-follow-tags"],
    ...["--tags", "--all", "--branches", "--prune", "--no-recurse-submodules"],
    // These push nothing, or remove refs instead of publishing them.
    ...["-n", "--dry-run", "-d", "--delete", "--mirror"],
  ]),
};
const GIT_PUSH_WITHOUT_PUBLISHING = new Set(["-n", "--dry-run", "-d", "--delete", "--mirror"]);

/** An invocation's options and its operands, or null when an option is not one it knows. */
interface Invocation {
  readonly options: ReadonlyMap<string, ShellWord | true>;
  readonly operands: readonly ShellWord[];
}

/**
 * The forge events `command` made, in order, at most 16. A line that cannot be read exactly
 * yields none.
 */
export function observedForgeEvents(
  command: string,
  context: ForgeCommandContext,
): ObservedForgeEvent[] {
  const commands = shellSimpleCommands(command);
  if (commands === null) return [];
  const events: ObservedForgeEvent[] = [];
  let moved = false;
  for (const words of commands) {
    const invoked = invokedWords(words);
    if (invoked === null) continue;
    const program = invoked[0]!;
    if (program.dynamic) continue;
    const name = program.text.slice(program.text.lastIndexOf("/") + 1);
    if (DIRECTORY_CHANGES.has(name)) moved = true;
    const repository = moved ? null : context.repository;
    const found =
      name === "gh"
        ? invoked[1]?.text === "api" && !invoked[1].dynamic
          ? ghApiEvents(invoked.slice(2), repository)
          : ghPullRequestEvents(invoked.slice(1), repository)
        : name === "git" && !moved
          ? gitTagEvents(invoked.slice(1))
          : [];
    for (const { event, target } of found) {
      if (events.length === EVENT_LIMIT) return events;
      events.push({ event, target, agentId: context.agentId, occurredAt: context.occurredAt });
    }
  }
  return events;
}

/** Splits `words` into known options and operands; null at any option `known` does not hold. */
function invocation(words: readonly ShellWord[], known: Options): Invocation | null {
  const options = new Map<string, ShellWord | true>();
  const operands: ShellWord[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (word.text === "--") {
      operands.push(...words.slice(at + 1));
      break;
    }
    if (!word.text.startsWith("-") || word.text === "-") {
      operands.push(word);
      continue;
    }
    if (word.dynamic) return null;
    const equals = word.text.indexOf("=");
    const name = equals === -1 ? word.text : word.text.slice(0, equals);
    if (known.values.has(name)) {
      const value =
        equals === -1 ? words[(at += 1)] : { text: word.text.slice(equals + 1), dynamic: false };
      if (value === undefined) return null;
      options.set(name, value);
    } else if (known.flags.has(name) && equals === -1) options.set(name, true);
    else if (known.flags.has(name) && name === "--force-with-lease") options.set(name, true);
    else if (/^-[A-Za-z0-9]{2,}$/u.test(word.text)) {
      // Joined short flags, such as `-fu`.
      const letters = [...word.text.slice(1)].map((letter) => `-${letter}`);
      if (!letters.every((letter) => known.flags.has(letter))) return null;
      for (const letter of letters) options.set(letter, true);
    } else return null;
  }
  return { options, operands };
}

const has = (found: Invocation, ...names: string[]) =>
  names.some((name) => found.options.has(name));

/** `owner/name` from a `--repo` value: `OWNER/REPO`, `HOST/OWNER/REPO`, or a URL. */
function repositoryOf(value: ShellWord): string | null {
  if (value.dynamic) return null;
  const path = value.text
    .replace(/^https?:\/\/[^/]+\//u, "")
    .replace(/\.git$/u, "")
    .replace(/\/$/u, "");
  const parts = path.split("/");
  const repository = parts.slice(-2).join("/");
  return parts.length <= 3 && REPOSITORY.test(repository) ? repository : null;
}

/** The pull request a `gh pr` command names, or null when it cannot be named exactly. */
function pullRequestTarget(found: Invocation, checkout: string | null): ObservedForgeTarget | null {
  if (found.operands.length > 1) return null;
  const option = found.options.get("-R") ?? found.options.get("--repo");
  const named = option === undefined || option === true ? null : repositoryOf(option);
  if (option !== undefined && named === null) return null;
  const operand = found.operands[0];
  if (operand?.dynamic) return null;
  const url = operand === undefined ? null : PULL_REQUEST_URL.exec(operand.text);
  if (url !== null) {
    const repository = `${url[1]}/${url[2]}`;
    if (named !== null && named.toLowerCase() !== repository.toLowerCase()) return null;
    return { kind: "pull_request", repository, number: Number(url[3]) };
  }
  const repository = named ?? checkout;
  if (repository === null) return null;
  if (operand === undefined) return { kind: "pull_request_of_branch", repository, branch: null };
  const number = PULL_REQUEST_NUMBER.exec(operand.text);
  if (number !== null) return { kind: "pull_request", repository, number: Number(number[1]) };
  return BRANCH.test(operand.text) && !operand.text.startsWith("-")
    ? { kind: "pull_request_of_branch", repository, branch: operand.text }
    : null;
}

type Found = { event: ObservedForgeEventName; target: ObservedForgeTarget };

/** The events of a `gh pr merge|close|review|comment` invocation, from the words after `gh`. */
function ghPullRequestEvents(words: readonly ShellWord[], checkout: string | null): Found[] {
  if (words[0]?.text !== "pr" || words[0].dynamic) return [];
  const subcommand = words[1]?.text;
  if (
    words[1]?.dynamic ||
    (subcommand !== "merge" &&
      subcommand !== "close" &&
      subcommand !== "review" &&
      subcommand !== "comment")
  )
    return [];
  const found = invocation(words.slice(2), GH_PR[subcommand]);
  if (found === null) return [];
  const target = pullRequestTarget(found, checkout);
  if (target === null) return [];
  switch (subcommand) {
    case "merge":
      // Enabling or disabling auto-merge merges nothing now.
      return has(found, "--auto", "--disable-auto") ? [] : [{ event: "pr_merged", target }];
    case "close":
      return has(found, "-c", "--comment")
        ? [
            { event: "review_commented", target },
            { event: "pr_closed", target },
          ]
        : [{ event: "pr_closed", target }];
    case "review":
      return [{ event: "review_commented", target }];
    case "comment":
      // Editing or deleting the last comment, or opening the browser, posts no new comment.
      return has(found, "--edit-last", "--delete-last", "-w", "--web")
        ? []
        : [{ event: "review_commented", target }];
  }
}

/** A line that may call the forge: `gh`, `curl`, or anything naming GitHub. */
const MENTIONS_FORGE = /\bgh\b|\bcurl\b|github/iu;
/** The `gh` subcommands that only read the forge, by command group. */
const GH_READS: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(["view", "checks", "list", "diff", "status"]),
  run: new Set(["view", "watch", "list"]),
  issue: new Set(["view", "list", "status"]),
  repo: new Set(["view", "list"]),
  release: new Set(["view", "list"]),
  workflow: new Set(["view", "list"]),
  auth: new Set(["status"]),
};
const GH_PR_POSTS = new Set(["merge", "close", "review", "comment"]);

/**
 * Whether `command` makes a forge call this reader cannot read exactly (ADR-0696 part 2), so its
 * session's comments could hide in it: a line it cannot read that mentions the forge, a `gh` call
 * that neither posts exactly nor only reads, `curl`, or another program given a word that names
 * `gh`, `curl`, or GitHub, such as `bash -c 'gh ...'` or an API URL. A line of exactly read
 * calls, read-only ones such as `gh pr checks --watch` included, makes none.
 */
export function unreadForgeCall(command: string, repository: string | null): boolean {
  if (!MENTIONS_FORGE.test(command)) return false;
  const commands = shellSimpleCommands(command);
  if (commands === null) return true;
  let moved = false;
  for (const words of commands) {
    const invoked = invokedWords(words);
    const program = invoked?.[0];
    if (invoked === null || program === undefined || program.dynamic) {
      if (words.some((word) => word.dynamic || MENTIONS_FORGE.test(word.text))) return true;
      continue;
    }
    const name = program.text.slice(program.text.lastIndexOf("/") + 1);
    if (DIRECTORY_CHANGES.has(name)) moved = true;
    if (name === "gh") {
      if (!ghReadsExactly(invoked.slice(1), moved ? null : repository)) return true;
    } else if (name === "curl" || name === "wget") return true;
    else if (name !== "git" && invoked.slice(1).some((word) => MENTIONS_FORGE.test(word.text)))
      return true;
  }
  return false;
}

/** Whether a `gh` call, from the words after `gh`, posts exactly what it names or only reads. */
function ghReadsExactly(words: readonly ShellWord[], checkout: string | null): boolean {
  const [group, sub] = words;
  if (group === undefined || group.dynamic || sub?.dynamic === true) return false;
  if (group.text === "api")
    return ghApiComment(words.slice(1), checkout) !== null || ghApiReadsOnly(words.slice(1));
  if (group.text === "pr" && sub !== undefined && GH_PR_POSTS.has(sub.text))
    return ghPullRequestEvents(words, checkout).length > 0;
  if (group.text === "search") return true;
  return sub !== undefined && GH_READS[group.text]?.has(sub.text) === true;
}

/** The review or comment a `gh api` POST makes, from the words after `api`. */
function ghApiEvents(words: readonly ShellWord[], checkout: string | null): Found[] {
  const comment = ghApiComment(words, checkout);
  return comment === null
    ? []
    : [{ event: "review_commented", target: { kind: "pull_request", ...comment } }];
}

/** The release tags a `git push` publishes by name, from the words after `git`. */
function gitTagEvents(words: readonly ShellWord[]): Found[] {
  // Options that point git at another checkout, such as `-C`, are not known, so they read as none.
  let push = 0;
  while (words[push] !== undefined && words[push]!.text.startsWith("-")) {
    const option = words[push]!;
    if (option.dynamic) return [];
    if (GIT_GLOBAL.values.has(option.text)) push += 2;
    else if (GIT_GLOBAL.flags.has(option.text)) push += 1;
    else return [];
  }
  if (words[push]?.text !== "push" || words[push]!.dynamic) return [];
  const found = invocation(words.slice(push + 1), GIT_PUSH);
  if (found === null || [...GIT_PUSH_WITHOUT_PUBLISHING].some((name) => found.options.has(name)))
    return [];
  const refspecs = found.operands.slice(1);
  const tags: Found[] = [];
  for (let at = 0; at < refspecs.length; at += 1) {
    const refspec = refspecs[at]!;
    const name =
      refspec.text === "tag" && !refspec.dynamic
        ? tagOfRefspec(refspecs[(at += 1)], true)
        : tagOfRefspec(refspec, false);
    if (name !== null && !tags.some(({ target }) => target.kind === "tag" && target.name === name))
      tags.push({ event: "tag_published", target: { kind: "tag", name } });
  }
  return tags;
}

/**
 * The release tag a refspec publishes: `v1.2.3`, `refs/tags/v1.2.3`, `+v1.2.3`, or
 * `src:refs/tags/v1.2.3`. A refspec with an empty source deletes, and publishes nothing.
 */
function tagOfRefspec(refspec: ShellWord | undefined, afterTag: boolean): string | null {
  if (refspec === undefined || refspec.dynamic) return null;
  const spec = refspec.text.replace(/^\+/u, "");
  const colon = spec.indexOf(":");
  if (colon === 0) return null;
  const destination = colon === -1 ? spec : spec.slice(colon + 1);
  const name = afterTag ? destination : destination.replace(/^refs\/tags\//u, "");
  return RELEASE_TAG.test(name) ? name : null;
}
