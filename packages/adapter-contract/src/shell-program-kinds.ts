// The kinds of programs the reading of what a shell command runs tells apart (ADR-0743): shells,
// interpreters of other languages, requests that send, and programs whose operands never run;
// and what a program that runs no code Lervo reads may still send or run unread.
import { ASSIGNMENT, EXPANSION, NAMES_GH } from "./shell-assignments.js";
import { ghUnreadable } from "./shell-github.js";

export const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish"]);
/** Programs that run code in a language other than the shell's. */
export const INTERPRETER =
  /^(?:python[\d.]*|pypy[\d.]*|node|nodejs|deno|bun|perl[\d.]*|ruby|php|osascript|pwsh|powershell|tsx|ts-node|lua|Rscript|awk|gawk|swift)$/u;
/** `curl` and `wget` options that send a body or a method other than `GET`. */
const SENDS =
  /^(?:-X|--request|-d|--data(?:-\w+)?|-F|--form(?:-string)?|--json|-T|--upload-file|--post-data|--post-file|--method|--body-data|--body-file)(?:=.*)?$|^-(?:X|d|F|T).+$/u;
/**
 * Words in another language's code that start a process, whose command Lervo cannot read from the
 * code: `node -e "execSync('g' + 'h pr review')"` runs `gh` without the word, and Perl's and
 * Ruby's `system q{g}.q{h}`, `exec "…"`, and `qx{…}` need no parentheses.
 */
export const STARTS_PROCESS =
  /child_process|subprocess|popen|os\.system|\bsystem\s*\(|\bspawn|execSync|execFile|\bexec[lv]p?e?\s*\(|\b(?:system|exec)\s+(?:q[qw]?\s*[^\w\s]|["'$@])|\bqx\s*[^\w\s]|do shell script|Deno\.(?:run|Command)|Bun\.spawn|ProcessBuilder|Runtime\.getRuntime|Process\.run/u;
/**
 * Programs whose operands are never commands, so a `gh` among them is only a word. A program not
 * here and not read above may run them: `vim -c '!gh …'`, `tmux new 'gh …'`,
 * `sqlite3 db '.shell gh …'`, or a tool that takes `--runner=gh`. What one of these runs through
 * an option, a subcommand, a variable, or a fixed file is read all the same: `git rebase -x`,
 * `man -P`, `GIT_EDITOR=…`, a git hook (`programCode`, `shellAssignmentCode`).
 */
const NEVER_RUNS = new Set(
  "echo printf which type whereis man grep egrep fgrep rg ag ack git lervo brew test [ cat head tail wc ls jq cut tr uniq diff cmp mkdir rmdir rm cp mv ln touch chmod chown stat file basename dirname realpath readlink tee true false cd pushd popd pwd export unset read sleep date shasum gzip gunzip".split(
    " ",
  ),
);

/**
 * What a statement whose program runs no code Lervo reads may still send or run unread, and where
 * the reading keeps it: a request `curl` or `wget` sends, a `gh` command whose words Lervo cannot
 * read, or the words, variables, or input of a program not in `NEVER_RUNS` that name `gh`.
 */
export function programUnread(
  words: readonly string[],
  written: readonly string[],
  input: readonly string[],
): { readonly into: "hidden" | "unread"; readonly text: string } | null {
  const program = words[0]!;
  if (program === "curl" || program === "wget") {
    if (!words.some((word) => SENDS.test(word))) return null;
    // With no URL written out, a target set by an expansion could be anywhere, GitHub included.
    const anywhere =
      !words.some((word) => /^https?:\/\/[^$`]*$/u.test(word)) &&
      words.some((word) => EXPANSION.test(word));
    return { into: anywhere ? "hidden" : "unread", text: words.join(" ") };
  }
  if (program === "gh") {
    const unreadable = ghUnreadable(words);
    return unreadable === null ? null : { into: unreadable, text: words.join(" ") };
  }
  const named = [...words.slice(1), ...written.filter((word) => ASSIGNMENT.test(word)), ...input];
  // A program Lervo does not read may run what its words or input name: `vim -c '!gh …'`.
  return !NEVER_RUNS.has(program) && named.some((text) => NAMES_GH.test(text))
    ? { into: "unread", text: [...written, ...input].join(" ") }
    : null;
}
