// Claims at first write for Claude Code (Lervo ADE coordination): the paths a tool call is about
// to write, and the pre-tool hook's answer. File tools name their path; a shell command is read
// for the few forms that plainly write, and anything it cannot resolve is left to the turn's end.
// The package exports this module alone as `./claims`, so the terminal hook runtime reads claims
// without loading the adapter.
import { readdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

import {
  HOOK_NO_ANSWER,
  type HostedBranchTarget,
  type HostedHeadMove,
  type HostedClaimAnswering,
  type HostedClaimDecision,
  type HostedWriteIntent,
  type HostedWriteTarget,
  MAX_CLAIM_REASON_CHARACTERS,
} from "@lervo/adapter-contract";
import { shellStatements, shellWordsFromCommand } from "@lervo/adapter-contract/shell";

import { gitBranchTargets, gitHeadMove } from "./git-branch-targets.js";

const FILE_TOOLS: Readonly<Record<string, "file_path" | "notebook_path">> = {
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};
/** The tools Claude Code's pre-tool hook sends for claims: the file tools, and the shell. */
export const CLAUDE_CLAIM_TOOLS = [...Object.keys(FILE_TOOLS), "Bash"].join("|");
/**
 * An output redirection: an optional descriptor such as `2` or `1`, its operator, and the operand
 * when it is attached, as in `2>err.log` or `>|out.txt`.
 */
const REDIRECTION = /^\d*(&>>|&>|>>|>\||>&|>)(.*)$/u;

/**
 * Whether a redirection's operand names a descriptor rather than a file. `2>&1` and `>&2`
 * duplicate one and `>&-` closes one, so they write no file; `>&out.txt` writes the file.
 */
function namesDescriptor(operator: string, operand: string): boolean {
  return (
    operand.startsWith("&") ||
    operand.startsWith("-") ||
    (operator === ">&" && /^\d+$/u.test(operand))
  );
}
const WILDCARD = /[*?[]/u;
/** The most files a glob claims one by one; past it the glob claims their folder. */
const MAXIMUM_GLOB_MATCHES = 2_000;

/**
 * A glob segment as a whole-name pattern, as the shell matches it: `*` any run, `?` one character,
 * and `[...]` one of a set, `!` or `^` negating it. Null for a set left open, which the shell would
 * take literally.
 */
function segmentPattern(segment: string): RegExp | null {
  let source = "";
  for (let at = 0; at < segment.length; at += 1) {
    const character = segment[at]!;
    if (character === "*") source += ".*";
    else if (character === "?") source += ".";
    else if (character === "[") {
      const end = segment.indexOf("]", at + 2);
      if (end < 0) return null;
      const set = segment.slice(at + 1, end);
      source +=
        `[${set.startsWith("!") || set.startsWith("^") ? `^${set.slice(1)}` : set}]`.replace(
          /\\/gu,
          "\\\\",
        );
      at = end;
    } else source += character.replace(/[.+^${}()|\\]/gu, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`, "u");
  } catch {
    // A set the shell reads but a pattern cannot, such as `[z-a]`, is claimed by its directory.
    return null;
  }
}

/**
 * The files a glob matches now when its wildcards are all in its last segment, as the shell will
 * expand it: a session editing `src/terminal-*.ts` claims those files, not all of `src`
 * (pli_6441dba0). Null when a wildcard sits in a directory, the directory cannot be read, or
 * nothing or more than 2,000 files match; the caller then claims the directory before the wildcard.
 */
function expandedGlob(operand: string, directory: string): string[] | null {
  const slash = operand.lastIndexOf("/");
  const parent = resolve(directory, slash < 0 ? "." : operand.slice(0, slash) || "/");
  const name = operand.slice(slash + 1);
  if (WILDCARD.test(operand.slice(0, Math.max(0, slash))) || name === "") return null;
  const pattern = segmentPattern(name);
  if (pattern === null) return null;
  let entries: string[];
  try {
    entries = readdirSync(parent);
  } catch {
    return null;
  }
  // A leading dot is matched only by a pattern that starts with one, as the shell does.
  const matched = entries
    .filter((entry) => (name.startsWith(".") || !entry.startsWith(".")) && pattern.test(entry))
    .sort();
  // A glob over thousands of files would fill the lease file by file; the folder holds them as one.
  return matched.length === 0 || matched.length > MAXIMUM_GLOB_MATCHES
    ? null
    : matched.map((entry) => resolve(parent, entry));
}

/**
 * The targets for an operand, or null when it cannot be resolved to a path: the shell expands it,
 * or it is relative and `from`, the directory the statement runs in, is null for unknown.
 */
function targets(operand: string, from: string | null, kind: "file" | "directory") {
  if (operand.includes("$") || operand.includes("`") || operand.startsWith("~")) return null;
  if (from === null && !isAbsolute(operand)) return null;
  // An absolute operand reads the same from every directory.
  const directory = from ?? "/";
  const wildcard = operand.search(WILDCARD);
  if (wildcard >= 0) {
    const expanded = expandedGlob(operand, directory);
    if (expanded !== null) return expanded.map((path) => ({ path, kind }));
    // Otherwise a glob claims the deepest directory before its first wildcard.
    const before = operand.slice(0, wildcard);
    const base = before.endsWith("/") ? before.slice(0, -1) : dirname(before);
    return [{ path: resolve(directory, base === "" ? "." : base), kind: "directory" as const }];
  }
  return [{ path: isAbsolute(operand) ? resolve(operand) : resolve(directory, operand), kind }];
}

/** A command's operands: its words that are not options. An empty word names no path. */
const operandsOf = (words: readonly string[]) =>
  words.filter((word) => word !== "" && !word.startsWith("-"));

/** The single-letter options of `sed` and `perl` whose value follows them, attached or next. */
const VALUE_OPTIONS = { sed: new Set(["e", "f", "l"]), perl: new Set(["e", "E", "I"]) } as const;
/** The long `sed` options whose value follows them, after `=` or as the next word. */
const SED_VALUE_OPTIONS = new Set(["--expression", "--file", "--line-length"]);

/**
 * The files an in-place `sed` or `perl` edits, or none when it does not edit in place. `-i` may
 * carry a backup suffix, attached as in `-i.bak` or, for BSD `sed`, as the next word when that
 * word is empty or starts with a dot, as in `sed -i '' …`. The values of `-e`, `-f`, and their
 * long forms are scripts, and the first operand is the script only when none of them is given.
 */
function inPlaceFiles(command: "sed" | "perl", rest: readonly string[]): string[] {
  let inPlace = false;
  let scripted = false;
  const operands: string[] = [];
  for (let at = 0; at < rest.length; at += 1) {
    const word = rest[at]!;
    if (word === "--") {
      operands.push(...rest.slice(at + 1));
      break;
    }
    if (word.startsWith("--")) {
      const [name, ...value] = word.split("=");
      if (name === "--in-place") inPlace = true;
      else if (command === "sed" && SED_VALUE_OPTIONS.has(name!)) {
        scripted ||= name !== "--line-length";
        if (value.length === 0) at += 1;
      }
      continue;
    }
    if (!word.startsWith("-") || word === "-") {
      operands.push(word);
      continue;
    }
    for (let letter = 1; letter < word.length; letter += 1) {
      const option = word[letter]!;
      const last = letter === word.length - 1;
      if (option === "i") {
        inPlace = true;
        const next = rest[at + 1];
        if (last && command === "sed" && next !== undefined && /^(?:\..*)?$/u.test(next)) at += 1;
        break;
      }
      if (VALUE_OPTIONS[command].has(option)) {
        scripted ||= option !== "l" && option !== "I";
        if (last) at += 1;
        break;
      }
    }
  }
  if (!inPlace) return [];
  return operandsOf(scripted ? operands : operands.slice(1));
}

/** The operands of a statement's command that it writes, with their kind. */
function written(words: readonly string[]): { operand: string; kind: "file" | "directory" }[] {
  const [command, ...rest] = words;
  const operands = operandsOf(rest);
  const recursive = rest.some((word) => /^-[a-zA-Z]*[rR]/u.test(word));
  switch (command) {
    case "tee":
    case "touch":
      return operands.map((operand) => ({ operand, kind: "file" }));
    case "mkdir":
      // A new directory changes no file, and a later write into it is claimed by its own target;
      // claiming the directory would refuse every file another conversation holds below it.
      return [];
    case "rmdir":
      return operands.map((operand) => ({ operand, kind: "directory" }));
    case "rm":
      return operands.map((operand) => ({ operand, kind: recursive ? "directory" : "file" }));
    case "mv":
      return operands.map((operand) => ({ operand, kind: "file" }));
    case "cp": {
      const last = operands.at(-1);
      return last === undefined ? [] : [{ operand: last, kind: recursive ? "directory" : "file" }];
    }
    case "sed":
    case "perl":
      return inPlaceFiles(command, rest).map((operand) => ({ operand, kind: "file" }));
    case "git": {
      const [subcommand, ...paths] = operands;
      return subcommand === "mv" || subcommand === "rm"
        ? paths.map((operand) => ({ operand, kind: "file" }))
        : [];
    }
    default:
      return [];
  }
}

/**
 * The directory a `cd` with `operands` moves to from `directory`, or null when its words do not
 * name exactly one: none, an option or `-`, a word the shell expands, a glob that does not match
 * one name, or a relative path from a directory that is itself unknown.
 */
function movedDirectory(operands: readonly string[], directory: string | null): string | null {
  const [operand] = operands;
  if (operand === undefined || operands.length !== 1 || operand.startsWith("-")) return null;
  // Asked for a file, a glob that matches nothing still answers with a directory, the folder before
  // it, where the `cd` does not go.
  const moved = targets(operand, directory, "file");
  return moved?.length === 1 && moved[0]!.kind === "file" ? moved[0]!.path : null;
}

/**
 * The targets a shell command writes, following each `cd` and reading its redirections, and the
 * branches its `git` statements push to or detach onto. After a `cd` whose directory cannot be
 * read, a relative path is unknown until a `cd` to an absolute one, never the session's own file.
 * A `cd` in a subshell holds until the subshell's `)`.
 */
function shellIntent(command: string, workingDirectory: string): HostedWriteIntent {
  const writeTargets: HostedWriteTarget[] = [];
  const branches: HostedBranchTarget[] = [];
  // A switch is on disk, so it outlasts the subshell it runs in.
  const headMoves: HostedHeadMove[] = [];
  // The directory of the shell and of each subshell open inside it, innermost last.
  const directories: (string | null)[] = [workingDirectory];
  let undetected = false;
  const add = (operand: string, directory: string | null, kind: "file" | "directory") => {
    // An operand that starts like an operator, such as `>>>>>`, is a misread word, not a path.
    const found = /^[<>]/u.test(operand) ? null : targets(operand, directory, kind);
    if (found === null) undetected = true;
    else
      for (const item of found)
        if (!item.path.startsWith("/dev/")) writeTargets.push({ ...item, operand });
  };
  for (const statement of shellStatements(command)) {
    const closed = statement.closed ?? [];
    for (let open = statement.opened ?? 0; open > 0; open -= 1)
      directories.push(directories.at(-1) ?? null);
    const inner = directories.length - 1;
    const directory = directories[inner] ?? null;
    const words: string[] = [];
    for (let at = 0; at < statement.words.length; at += 1) {
      const word = statement.words[at]!;
      // Input redirection reads; its file is not an operand.
      if (word.startsWith("<")) {
        if (word === "<" || word === "<<" || word === "<<-" || word === "<<<") at += 1;
        continue;
      }
      const redirect = REDIRECTION.exec(word);
      if (redirect === null) {
        words.push(word);
        continue;
      }
      const operator = redirect[1]!;
      const operand = redirect[2] !== "" ? redirect[2] : statement.words[(at += 1)];
      if (operand !== undefined && !namesDescriptor(operator, operand)) {
        // A redirection after a subshell's `)`, as in `(cd x) > a`, is the outer shell's.
        const outer = closed.filter((before) => before <= at).length;
        add(operand, directories[inner - outer] ?? null, "file");
      }
    }
    const invoked = shellWordsFromCommand(words);
    if (invoked[0] === "cd") {
      const moved = movedDirectory(invoked.slice(1), directory);
      if (moved === null) undetected = true;
      directories[inner] = moved;
    } else {
      for (const { operand, kind } of written(invoked)) add(operand, directory, kind);
      branches.push(...gitBranchTargets(invoked, directory, workingDirectory, headMoves));
      const move = gitHeadMove(invoked, directory, workingDirectory);
      if (move !== null) headMoves.push(move);
    }
    directories.length -= closed.length;
  }
  return {
    toolClass: "shell",
    targets: writeTargets,
    detection: undetected ? "undetected" : "parsed",
    ...(branches.length === 0 ? {} : { branches }),
  };
}

/**
 * The write intent of a Claude Code tool call: a file tool's own path, or the targets a `Bash`
 * command plainly writes. It reads only the path fields and the command, never the content.
 */
export function claudeWriteIntent(
  toolName: string,
  input: unknown,
  workingDirectory: string,
): HostedWriteIntent | null {
  const fields = (input ?? {}) as Record<string, unknown>;
  const field = FILE_TOOLS[toolName];
  if (field !== undefined) {
    const path = fields[field];
    if (typeof path !== "string" || path.length === 0)
      return { toolClass: "file", targets: [], detection: "undetected" };
    return {
      toolClass: toolName === "NotebookEdit" ? "notebook" : "file",
      targets: [{ path: resolve(workingDirectory, path), kind: "file" }],
      detection: "exact",
    };
  }
  if (toolName !== "Bash") return null;
  const command = fields.command;
  return typeof command === "string"
    ? shellIntent(command, workingDirectory)
    : { toolClass: "shell", targets: [], detection: "undetected" };
}

/**
 * What Claude Code's `PreToolUse` hook prints. A refusal denies the call with its reason, which
 * Claude Code gives the model; anything else prints no decision, never `allow`, which would skip
 * the owner's own permission settings, and gives its notice, when it has one, as context.
 */
export function claudeClaimAnswer(decision: HostedClaimDecision): string {
  if (decision.decision !== "deny") {
    if (decision.notice === undefined || decision.notice === "") return HOOK_NO_ANSWER;
    return `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: decision.notice.slice(0, MAX_CLAIM_REASON_CHARACTERS),
      },
    })}\n`;
  }
  return `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: decision.reason.slice(0, MAX_CLAIM_REASON_CHARACTERS),
    },
  })}\n`;
}

/** Claude Code's claim reading, for the terminal hook runtime. */
export const claudeClaims: HostedClaimAnswering = {
  claimTools: CLAUDE_CLAIM_TOOLS,
  writeIntent: claudeWriteIntent,
  claimAnswer: claudeClaimAnswer,
};
