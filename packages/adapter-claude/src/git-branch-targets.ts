// The branches a `git` statement pushes to or detaches onto (Lervo ADE coordination, "Branch
// claims"): read from the words alone, never by running Git. Names stay as written, and the CLI
// resolves them in the statement's directory.
import { isAbsolute, resolve } from "node:path";

import type { HostedBranchTarget, HostedHeadMove } from "@lervo/adapter-contract";

import { expands, headDestination } from "./git-head-moves.js";

/** Git's global options whose value is the next word unless attached with `=`. */
const GLOBAL_VALUE_OPTIONS = new Set([
  "-c",
  "--config-env",
  "--exec-path",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--list-cmds",
]);
/** Global options that point Git at another repository, whose branches Lervo does not judge. */
const OTHER_REPOSITORY_OPTIONS = new Set(["--git-dir", "--work-tree", "--namespace"]);
/** `git push` options whose value is the next word unless attached with `=`. */
const PUSH_VALUE_OPTIONS = new Set(["--repo", "--push-option", "--receive-pack", "--exec"]);
/** `git push` options that push every branch, so the words name no single destination. */
const PUSH_EVERY_BRANCH = new Set(["--all", "--branches", "--mirror"]);
interface GitCall {
  readonly subcommand: string;
  readonly arguments_: readonly string[];
  readonly directory: string;
  /** False when an unread directory or a global option hides which repository Git reads. */
  readonly known: boolean;
}

/**
 * The statement's subcommand after Git's global options, with `-C` applied to `directory`. When
 * the directory cannot be read, the call is not `known` and names `workingDirectory` instead.
 */
function gitCall(
  words: readonly string[],
  directory: string | null,
  workingDirectory: string,
): GitCall | null {
  let at = 1;
  let known = true;
  let current = directory;
  while (at < words.length) {
    const word = words[at]!;
    if (word === "-C") {
      const value = words[at + 1];
      if (value === undefined) return null;
      if (expands(value)) current = null;
      else if (isAbsolute(value)) current = resolve(value);
      else if (current !== null) current = resolve(current, value);
      at += 2;
      continue;
    }
    if (!word.startsWith("-")) break;
    const name = word.split("=")[0]!;
    if (OTHER_REPOSITORY_OPTIONS.has(name)) known = false;
    at += GLOBAL_VALUE_OPTIONS.has(word) ? 2 : 1;
  }
  const subcommand = words[at];
  if (subcommand === undefined) return null;
  return {
    subcommand,
    arguments_: words.slice(at + 1),
    directory: current ?? workingDirectory,
    known: known && current !== null,
  };
}

/** A push's options and positional words, or null when it pushes tags alone. */
function pushWords(arguments_: readonly string[]) {
  const positional: string[] = [];
  let every = false;
  let deletes = false;
  let tags = false;
  for (let at = 0; at < arguments_.length; at += 1) {
    const word = arguments_[at]!;
    if (word === "--") {
      positional.push(...arguments_.slice(at + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      positional.push(word);
      continue;
    }
    const name = word.split("=")[0]!;
    if (PUSH_EVERY_BRANCH.has(name)) every = true;
    else if (name === "--delete") deletes = true;
    else if (name === "--tags") tags = true;
    else if (PUSH_VALUE_OPTIONS.has(word)) at += 1;
    else if (/^-[a-zA-Z]+$/u.test(word)) {
      // Short options cluster; `-o` takes the rest of the word or the next one as its value.
      const letters = word.slice(1);
      const option = letters.indexOf("o");
      if (letters.slice(0, option === -1 ? letters.length : option).includes("d")) deletes = true;
      if (option !== -1 && option === letters.length - 1) at += 1;
    }
  }
  return { positional, every, deletes, tags };
}

/** One refspec's target, or null for a refspec that writes no branch, such as a tag. */
function refspecTarget(
  refspec: string,
  base: Omit<HostedBranchTarget, "source" | "destination" | "resolvable" | "operand">,
  resolvable: boolean,
  deletes: boolean,
): HostedBranchTarget | null {
  const spec = refspec.startsWith("+") ? refspec.slice(1) : refspec;
  const unread = !resolvable || expands(spec) || spec.includes("*");
  const colon = spec.indexOf(":");
  const source = deletes ? null : colon === -1 ? spec : spec.slice(0, colon);
  const destination = deletes ? spec : colon === -1 ? null : spec.slice(colon + 1);
  if ((destination ?? source ?? "").startsWith("refs/tags/")) return null;
  const named = { source: source || null, destination: destination || null };
  return {
    ...base,
    ...named,
    // A bare `:` pushes every matching branch, so it names none.
    resolvable: !unread && (named.source !== null || named.destination !== null),
    operand: refspec,
  };
}

/** The branches a `git push` writes. */
function pushTargets(call: GitCall): HostedBranchTarget[] {
  const { positional, every, deletes, tags } = pushWords(call.arguments_);
  const [remote, ...refspecs] = positional;
  const base = { operation: "push" as const, directory: call.directory, remote: remote ?? null };
  const resolvable = call.known && !every && (remote === undefined || !expands(remote));
  if (refspecs.length === 0) {
    // `--tags` alone pushes tags and no branch; anything else follows the current branch.
    if (tags && !every) return [];
    return [
      {
        ...base,
        source: null,
        destination: null,
        resolvable,
        operand: ["git", "push", ...call.arguments_].join(" "),
      },
    ];
  }
  return refspecs.flatMap((refspec) => {
    const target = refspecTarget(refspec, base, resolvable, deletes);
    return target === null ? [] : [target];
  });
}

/**
 * The start point a detached switch or checkout moves to, or none for any other form. One the
 * shell expands, or one in a repository Lervo cannot tell, names none either: a detach writes no
 * branch, and a later push that follows it is judged from the move (`gitHeadMove`).
 */
function detachTargets(call: GitCall): HostedBranchTarget[] {
  const to = call.known ? headDestination(call.subcommand, call.arguments_) : null;
  if (to === null || (to.kind !== "start" && to.kind !== "detached")) return [];
  if (to.start === null || to.start === "HEAD") return [];
  return [
    {
      operation: "detach",
      directory: call.directory,
      remote: null,
      source: to.start,
      destination: null,
      resolvable: true,
      operand: to.start,
    },
  ];
}

/**
 * The branches a statement whose command is `git` pushes to or detaches onto: every `git push`
 * form, and `git switch --detach <start>` or `git checkout [--detach] <start>`. A checkout with
 * paths, or one that creates a branch, names none. `directory` is where the statement runs, or null
 * when an earlier `cd` left it unknown; a push there is not resolvable, and a detach names none.
 * `headMoves` are the switches before it in the same command, which its pushes carry.
 */
export function gitBranchTargets(
  words: readonly string[],
  directory: string | null,
  workingDirectory: string,
  headMoves: readonly HostedHeadMove[],
): HostedBranchTarget[] {
  if (words[0] !== "git") return [];
  const call = gitCall(words, directory, workingDirectory);
  if (call === null) return [];
  if (call.subcommand !== "push") return detachTargets(call);
  const targets = pushTargets(call);
  return headMoves.length === 0
    ? targets
    : targets.map((target) => ({ ...target, headMoves: [...headMoves] }));
}

/** The switch a `git` statement makes, or null when it moves no `HEAD`. */
export function gitHeadMove(
  words: readonly string[],
  directory: string | null,
  workingDirectory: string,
): HostedHeadMove | null {
  if (words[0] !== "git") return null;
  const call = gitCall(words, directory, workingDirectory);
  const to = call === null ? null : headDestination(call.subcommand, call.arguments_);
  return to === null ? null : { ...to, directory: call!.known ? call!.directory : null };
}
