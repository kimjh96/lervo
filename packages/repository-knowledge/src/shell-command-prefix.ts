/**
 * The program a simple command runs, past what only starts or wraps it: assignments, the shell's
 * reserved words before a command (`if`, `then`, `while`, `!`, `{`), and the runners that run the
 * rest of their words as a command (`command`, `exec`, `nohup`, `time`, `timeout`, `nice`, `env`).
 * A runner with an option this reader does not know makes the command unreadable, so it is never
 * guessed (ADR-0696 part 2).
 */
import type { ShellWord } from "./shell-simple-commands.js";

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
/** Reserved words that can come before a command in the same simple command. */
const RESERVED = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{"]);
/** Runners whose options take no value, as each accepts them. */
const FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  command: new Set(["-p"]),
  exec: new Set(["-c", "-l"]),
  nohup: new Set(),
  time: new Set(["-p"]),
  timeout: new Set(["--preserve-status", "--foreground", "-v", "--verbose"]),
  nice: new Set(),
  env: new Set(["-i", "--ignore-environment", "-0", "--null"]),
};
/** Runner options that take the next word, or an attached `=value`, as their value. */
const VALUES: Readonly<Record<string, ReadonlySet<string>>> = {
  exec: new Set(["-a"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  nice: new Set(["-n", "--adjustment"]),
  env: new Set(["-u", "--unset", "-C", "--chdir"]),
};
/** Runners whose first operand is theirs, not the command's: `timeout`'s duration. */
const LEADING_OPERANDS: Readonly<Record<string, number>> = { timeout: 1 };

/** The words that name the program and its arguments, or null when they cannot be read. */
export function invokedWords(words: readonly ShellWord[]): readonly ShellWord[] | null {
  let at = 0;
  for (;;) {
    const word = words[at];
    if (word === undefined) return null;
    if (ASSIGNMENT.test(word.text)) {
      at += 1;
      continue;
    }
    if (word.dynamic) return words.slice(at);
    if (RESERVED.has(word.text)) {
      at += 1;
      continue;
    }
    const runner = word.text;
    if (FLAGS[runner] === undefined) return words.slice(at);
    // `env --chdir` runs the command in another directory, whose repository is not known.
    const after = runnerOperands(words, at + 1, runner);
    if (after === null) return null;
    at = after;
  }
}

/** Where the command a runner runs begins, or null at an option it does not know. */
function runnerOperands(words: readonly ShellWord[], from: number, runner: string): number | null {
  let at = from;
  let leading = LEADING_OPERANDS[runner] ?? 0;
  for (;;) {
    const word = words[at];
    if (word === undefined) return null;
    if (word.dynamic) return leading > 0 ? null : at;
    if (word.text === "--") return at + 1 + leading;
    if (runner === "nice" && /^-\d+$/u.test(word.text)) {
      at += 1;
      continue;
    }
    if (word.text.startsWith("-") && word.text !== "-") {
      const equals = word.text.indexOf("=");
      const name = equals === -1 ? word.text : word.text.slice(0, equals);
      if (name === "-C" || name === "--chdir") return null;
      if (VALUES[runner]?.has(name)) at += equals === -1 ? 2 : 1;
      else if (FLAGS[runner]!.has(name) && equals === -1) at += 1;
      else return null;
      continue;
    }
    if (leading > 0) {
      leading -= 1;
      at += 1;
      continue;
    }
    return at;
  }
}
