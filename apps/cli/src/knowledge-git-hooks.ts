// Lervo's Git hooks (ADR-0687, delivery, "Lervo Git hooks"): `pre-commit` and `pre-push` in the
// checkout's Git hooks directory, which is not repository content, run the acknowledgement gate.
// Lervo owns only a hook file it wrote, which says so on its second line. A hook of the user's at
// that path stays byte for byte as it is: Lervo neither installs beside it nor moves or wraps it,
// and the checkout relies on the provider hook (owner rule `rule_9e8793dd03de606e27251917`). A
// `core.hooksPath` Lervo did not set, such as husky's, gets nothing either. A repository keeps its own
// check in the tracked `.lervo/hooks/<hook>`, which Lervo's hook runs once the gate lets the action
// run, in a checkout that opted in (ADR-0704), so it needs no file of its own in the hooks directory.
// The `pre-push` hook also names each head a push may send, which the turn's end checks against Git
// and keeps with its work record, so the record lands by it however it merged (ADR-0789, ADR-0795).
import { chmod, link, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { messageText } from "@lervo/message-catalog";

import { AI_SESSION_SHELL_TEST } from "./ai-session.js";
import { DEFAULT_TRACKING_REF } from "./work-landed.js";

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;

export const KNOWLEDGE_GIT_HOOKS = ["pre-commit", "pre-push"] as const;
export type KnowledgeGitHookName = (typeof KNOWLEDGE_GIT_HOOKS)[number];

/** The line that marks a hook file as Lervo's; Lervo replaces only a file that carries it. */
export const KNOWLEDGE_GIT_HOOK_MARKER = "# lervo-managed: knowledge-gate";
/** How long a hook waits for its Lervo call before it lets the action run unchecked. */
export const GATE_SECONDS = 2;
/** `lervo knowledge gate`'s status for a held action; see `GATE_HELD_EXIT`. */
const HELD_STATUS = 3;
/** Where a repository keeps its own hooks, relative to the worktree's top level; tracked content. */
const REPOSITORY_GIT_HOOK_DIRECTORY = ".lervo/hooks";
/**
 * The checkout's opt-in to run them. Checking out a branch must not run its code, which is why Git
 * never clones hooks, so the opt-in is Git config outside the tree, shared by every worktree.
 */
export const REPOSITORY_GIT_HOOKS_CONFIG = "lervo.repositoryHooks";

/**
 * Git's `pre-push` input, kept in a file so the repository's hook reads it after the hook has. Where
 * no file can be made, the repository's hook reads Git's input itself and no head is kept.
 */
const PUSH_INPUT = `input=$(mktemp "\${TMPDIR:-/tmp}/lervo-push.XXXXXX") || input=
[ -z "$input" ] || cat >"$input" || { rm -f "$input"; input=; }`;

/**
 * Appends \`<commit> <remote ref> <time> <remote>\` for each head the push may send to
 * \`lervo/pushed\` under the Git directory (ADR-0789, ADR-0795). Its first argument is the remote
 * Git pushes to; a push to a URL, which no remote-tracking ref follows, names nothing. A deletion's
 * zero commit, and a commit the default branch already held, which no landing of this push can
 * show, are skipped. The hook runs before anything is sent, so a line is a candidate the turn's end
 * checks against the remote-tracking ref. A failure keeps no head and never refuses the push.
 */
const PUSHED_MARKER = `lervo_pushed() {
  git config --get "remote.$1.url" >/dev/null 2>&1 || return 0
  marker=$(git rev-parse --git-path lervo/pushed 2>/dev/null) || return 0
  mkdir -p "$(dirname "$marker")" 2>/dev/null || return 0
  at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  while read -r local_ref local_sha remote_ref remote_sha; do
    case "$local_sha" in *[!0]*) ;; *) continue ;; esac
    git merge-base --is-ancestor "$local_sha" ${DEFAULT_TRACKING_REF} 2>/dev/null && continue
    printf '%s %s %s %s\\n' "$local_sha" "$remote_ref" "$at" "$1" >>"$marker" 2>/dev/null
  done
  return 0
}
`;

/** A text as one single-quoted shell word. */
const shellWord = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * What the hook does when no check decided in time (ADR-0855, section 8). The miss is marked with
 * its cause, and the code is shown, whoever acts. An AI session is refused where no check will ever
 * finish. For a person the hook finishes the rule check itself: the gate holds only an AI session,
 * and the hook knows by the gate's own variables that none acts, so the answer is that the action
 * runs. An action whose check goes on past the deadline runs too.
 */
function uncheckedAction(action: "commit" | "push"): string {
  // `printf` puts the hook's own path where the message asks for one.
  const missing = messageText("knowledgeGate.hook.lervoMissing", { action, hook: "%s" });
  const failed = messageText("knowledgeGate.hook.gateFailed", { action });
  const missingPerson = messageText("knowledgeGate.hook.lervoMissing.person", {
    action,
    hook: "%s",
  });
  const failedPerson = messageText("knowledgeGate.hook.gateFailed.person", { action });
  const late = messageText("knowledgeGate.hook.deadline", { action, seconds: GATE_SECONDS });
  return `lervo_unchecked() {
  lervo_failed_open "$@"
  if [ "$1" = deadline ]; then
    printf '%s\\n' ${shellWord(late)} >&2
    return 0
  fi
  if ! ${AI_SESSION_SHELL_TEST}; then
    case "$1" in
      lervo_missing) printf ${shellWord(`${missingPerson}\\n`)} "$0" >&2 ;;
      *) printf '%s\\n' ${shellWord(failedPerson)} >&2 ;;
    esac
    return 0
  fi
  case "$1" in
    lervo_missing) printf ${shellWord(`${missing}\\n`)} "$0" >&2 ;;
    *) printf '%s\\n' ${shellWord(failed)} >&2 ;;
  esac
  [ -z "$input" ] || rm -f "$input"
  exit 1
}
`;
}

/**
 * The hook's script. It runs `lervo knowledge gate` with a two-second watchdog. Status 3 holds the
 * action. Any other failure, a missing `lervo`, or the timeout appends a line to the failed-open
 * marker, with its cause and the check's ID, which the next Lervo call in the checkout records. A
 * person's action then runs, since the check holds only an AI session; an AI session's is refused,
 * or, at the timeout, runs. Either is told with a code (`uncheckedAction`). The watchdog and the
 * gate race for one claim link named by the check ID (ADR-0855): the watchdog stops waiting only when its link wins, so a gate that has
 * decided is never stopped, and a gate that lost goes on to record its decision late. Git's stderr
 * shows what a gate that answered wrote before the hook acted on it, whether it held the action,
 * let it run with notices, failed, or crashed. The hook acts when the gate ends or, for a gate that
 * named its decision, at the deadline, so what such a gate writes after that is not shown there;
 * Lervo keeps it elsewhere (see the delivery specification's "Lervo Git hooks"). What a gate the
 * hook gave up on wrote is dropped. The hook prints nothing about the watchdog: a gate that
 * finished in time stops and reaps it, and a gate it gave up on shows as that marker line and the
 * line that says so, never as the shell's job report. Whenever the gate lets the action run in
 * a checkout that set `lervo.repositoryHooks` to true, the repository's own `.lervo/hooks/<hook>`
 * runs next with Git's arguments and input, and its status decides. One that is there but cannot
 * run refuses the action with the reason. A `pre-push` keeps Git's input in a file first, and once
 * the push is let run, appends each branch head it may send to the pushed-heads marker, which the
 * turn's end in the checkout keeps with its work record (ADR-0789).
 *
 * @reader program The shell runs it. Every line it shows a person or an agent is a catalog message.
 */
export function knowledgeGitHookScript(hook: KnowledgeGitHookName): string {
  const action = hook === "pre-commit" ? "commit" : "push";
  const push = hook === "pre-push";
  // `printf` puts the path of the repository's own hook where the message asks for one.
  const notExecutable = messageText("knowledgeGate.hook.notExecutable", { action, hook: "%s" });
  return `#!/bin/sh
${KNOWLEDGE_GIT_HOOK_MARKER} v7 (${hook}). Lervo replaces this file on upgrade.
# It holds an agent session's ${action} until the session acknowledges changed owner rules, and lets
# every other ${action} run. Where Lervo is missing or fails, it refuses an agent session's ${action}
# and lets a person's run. After ${GATE_SECONDS} seconds it lets the ${action} run. It says so each time.
# Where ${REPOSITORY_GIT_HOOKS_CONFIG} is true, ${REPOSITORY_GIT_HOOK_DIRECTORY}/${hook} then decides.
action=${action}
${push ? PUSH_INPUT : "input="}
lervo_failed_open() {
  marker=$(git rev-parse --git-path lervo/failed-open 2>/dev/null) || return 0
  mkdir -p "$(dirname "$marker")" 2>/dev/null || return 0
  printf '%s git_hook %s %s%s\\n' "$action" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "\${2:+ $2}" >>"$marker" 2>/dev/null
  return 0
}
${uncheckedAction(action)}${push ? PUSHED_MARKER : ""}repository_hook() {
  status=0
  if [ "$(git config --bool --get ${REPOSITORY_GIT_HOOKS_CONFIG} 2>/dev/null)" = true ] &&
    top=$(git rev-parse --show-toplevel 2>/dev/null) &&
    own="$top/${REPOSITORY_GIT_HOOK_DIRECTORY}/${hook}" && [ -e "$own" ]; then
    if [ ! -f "$own" ] || [ ! -x "$own" ]; then
      printf ${shellWord(`${notExecutable}\\n`)} "$own" >&2
      status=1
    elif [ -n "$input" ]; then
      "$own" "$@" <"$input"
      status=$?
    else
      "$own" "$@"
      status=$?
    fi
  fi
  ${push ? '[ "$status" -ne 0 ] || [ -z "$input" ] || lervo_pushed "$1" <"$input"\n  ' : ""}[ -z "$input" ] || rm -f "$input"
  exit "$status"
}
command -v lervo >/dev/null 2>&1 || { lervo_unchecked lervo_missing; repository_hook "$@"; }
# The gate writes to a file, not to Git's output, so nothing it leaves running keeps Git waiting.
output=$(mktemp "\${TMPDIR:-/tmp}/lervo-gate.XXXXXXXXXX") || { lervo_unchecked gate_failed; repository_hook "$@"; }
check=$(basename "$output")
checks=$(git rev-parse --git-path lervo/checks 2>/dev/null) && mkdir -p "$checks" 2>/dev/null ||
  { rm -f "$output"; lervo_unchecked gate_failed "$check"; repository_hook "$@"; }
claim="$checks/$check"
# The subshell writes the gate's status; stopping it leaves the gate itself running to its end.
( lervo knowledge gate --action "$action" --claim "$claim" </dev/null >"$output" 2>&1
  echo $? >"$output.status" ) </dev/null >/dev/null 2>&1 &
gate=$!
# At the deadline the hook stops waiting whatever the gate is doing: a gate that decided named its
# decision in the claim, and one that did not finds the claim taken and records its result late.
( sleep ${GATE_SECONDS}; ln -s deadline "$claim" 2>/dev/null; kill "$gate" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
watchdog=$!
wait "$gate" 2>/dev/null
# Both waits discard the shell's own job report, such as \`Terminated: 15\`: a gate the watchdog
# gave up on shows only as the failed-open marker line and the message below.
kill "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
status=$(cat "$output.status" 2>/dev/null)
rm -f "$output.status"
# The claim names the gate's decision, which is the answer even while the gate still records; the
# hook removes it. A late gate removes the watchdog's link itself.
case "$(readlink "$claim" 2>/dev/null)" in
  held) rm -f "$claim"; status=${HELD_STATUS} ;;
  allowed) rm -f "$claim"; status=0 ;;
  deadline) status= ;;
esac
# No status is the hook's own giving up: what the gate wrote so far is no answer, and it shows only
# as the marker line and the message that the ${action} goes on. The gate records its result late.
if [ -z "$status" ]; then
  rm -f "$output"
  lervo_unchecked deadline "$check"
  repository_hook "$@"
fi
# Git's output shows what a gate that answered wrote by now, whether it held the action, let it run
# with notices such as the documents a commit makes suspect (ADR-0716), or failed or crashed. A
# gate still running past the deadline writes the rest to the removed file: its commit's suspects
# stay in the store's commit_gate set, and a marker it could not replay stays for the next call.
cat "$output" >&2
rm -f "$output"
if [ "$status" = ${HELD_STATUS} ]; then
  [ -z "$input" ] || rm -f "$input"
  exit 1
fi
[ "$status" = 0 ] || lervo_unchecked gate_failed "$check"
repository_hook "$@"
`;
}

/**
 * What Lervo does with one hook path:
 * - `create`: nothing is there; Lervo installs its hook.
 * - `update`: Lervo's own earlier hook is there; Lervo replaces it.
 * - `unchanged`: Lervo's current hook is there.
 * - `skipped_user_owned`: a hook of the user's is there; Lervo leaves it and installs nothing.
 */
export interface KnowledgeGitHookTarget {
  hook: KnowledgeGitHookName;
  path: string;
  action: "create" | "update" | "unchanged" | "skipped_user_owned";
}

export type KnowledgeGitHooksInspection =
  | { state: "hooks"; directory: string; targets: KnowledgeGitHookTarget[] }
  /** `core.hooksPath` names a directory Lervo does not own; nothing is installed there. */
  | { state: "foreign_hooks_path"; directory: string }
  /** Not a Git checkout, or Git could not say where its hooks are. */
  | { state: "unavailable" };

export interface KnowledgeGitHooksPorts {
  git(checkout: string, args: readonly string[]): Promise<string | null>;
}

export const defaultKnowledgeGitHooksPorts: KnowledgeGitHooksPorts = {
  async git(checkout, args) {
    try {
      const { stdout } = await run("git", [...args], { cwd: checkout, timeout: GIT_TIMEOUT_MS });
      return stdout.trim();
    } catch {
      return null;
    }
  },
};

async function readHook(path: string): Promise<string | null> {
  const stats = await lstat(path).catch(() => null);
  if (stats === null) return null;
  // A link or directory is the user's arrangement, never a file Lervo wrote.
  if (!stats.isFile()) return "";
  return readFile(path, "utf8");
}

/** Where the checkout's hooks are and what Lervo would do with each of its two. */
export async function inspectKnowledgeGitHooks(
  checkout: string,
  ports: KnowledgeGitHooksPorts = defaultKnowledgeGitHooksPorts,
): Promise<KnowledgeGitHooksInspection> {
  const hooksPath = await ports.git(checkout, ["config", "--get", "core.hooksPath"]);
  const named = await ports.git(checkout, ["rev-parse", "--git-path", "hooks"]);
  if (named === null || named === "") return { state: "unavailable" };
  const directory = isAbsolute(named) ? named : resolve(checkout, named);
  if (hooksPath !== null && hooksPath !== "") return { state: "foreign_hooks_path", directory };
  const targets: KnowledgeGitHookTarget[] = [];
  for (const hook of KNOWLEDGE_GIT_HOOKS) {
    const path = resolve(directory, hook);
    const existing = await readHook(path);
    const action =
      existing === null
        ? "create"
        : !existing.split("\n", 3)[1]?.startsWith(KNOWLEDGE_GIT_HOOK_MARKER)
          ? "skipped_user_owned"
          : existing === knowledgeGitHookScript(hook)
            ? "unchanged"
            : "update";
    targets.push({ hook, path, action });
  }
  return { state: "hooks", directory, targets };
}

/**
 * Installs or replaces Lervo's own hooks the inspection named, each in one link or rename, and
 * returns the paths written. A path that holds a file of the user's by the time it is written is
 * left alone.
 */
export async function applyKnowledgeGitHooks(
  inspection: KnowledgeGitHooksInspection,
): Promise<string[]> {
  if (inspection.state !== "hooks") return [];
  const written: string[] = [];
  for (const target of inspection.targets) {
    if (target.action !== "create" && target.action !== "update") continue;
    const existing = await readHook(target.path);
    if (existing !== null && !existing.split("\n", 3)[1]?.startsWith(KNOWLEDGE_GIT_HOOK_MARKER))
      continue;
    await mkdir(dirname(target.path), { recursive: true });
    const temporary = `${target.path}.lervo-${process.pid}`;
    try {
      await writeFile(temporary, knowledgeGitHookScript(target.hook), { mode: 0o755 });
      await chmod(temporary, 0o755);
      // A new hook is linked into place, which fails rather than replace a file that appeared.
      if (existing === null) await link(temporary, target.path);
      else await rename(temporary, target.path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
    written.push(target.path);
  }
  return written;
}
