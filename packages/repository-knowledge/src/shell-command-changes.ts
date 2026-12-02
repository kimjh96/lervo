/**
 * What a session's shell command changed outside its conversation, as loop detection credits it
 * (ADR-0697, amendment of 2026-12-02): a write to the forge, or a Lervo command that changes
 * state. Each change has a target, so one target gives credit once. A commit, a push, and a merge
 * are no change here: Lervo's records show those, and a command that did nothing succeeds too.
 * Quoted text and here-documents are words or nothing, never commands.
 */
import { ghApiReadsOnly } from "./gh-api-command.js";
import { invokedWords } from "./shell-command-prefix.js";
import { provenCommands } from "./shell-proven-commands.js";
import { shellListedCommands, type ShellWord } from "./shell-simple-commands.js";

/**
 * A line's changes, by target; `looked` when it did anything but a session's bookkeeping and
 * talk; `unread` when the line could not be followed, so its changes are not known.
 */
export interface ShellCommandReport {
  readonly targets: readonly string[];
  readonly looked: boolean;
  readonly unread: boolean;
}

const GH_WRITES: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(["close", "comment", "create", "edit", "ready", "reopen", "review"]),
  issue: new Set(["close", "comment", "create", "edit", "reopen"]),
  release: new Set(["create", "delete", "edit", "upload"]),
  run: new Set(["cancel", "rerun"]),
  workflow: new Set(["run"]),
};
const PLAN_WRITES = new Set(["cancel", "done", "move", "start", "supersede"]);
/** Lervo commands that only keep a session's own records, or talk to another conversation. */
const LERVO_BOOKKEEPING = new Set([
  "agent commitment",
  "knowledge ack",
  "terminal declare",
  "workspace done",
  "workspace send",
  "workspace start",
  "workstream current",
  "workstream start",
  "workstream update",
]);
/** Programs that neither change nor show anything outside the line itself. */
const IDLE = new Set(": cd echo exit export popd printf pushd set sleep true wait".split(" "));
/** Options that make a command describe itself or rehearse. */
const HARMLESS = new Set(["--dry-run", "--help", "-h", "--version"]);
const ENDPOINT_NUMBER = /\/(?:issues|pulls)\/(\d{1,7})(?:\/|$)/u;

const operand = (words: readonly ShellWord[]): string =>
  words.find((word) => !word.text.startsWith("-"))?.text ?? "";

function ghTarget(words: readonly ShellWord[]): string | null {
  const [group, sub, ...rest] = words;
  if (group === undefined) return null;
  if (group.text === "api") {
    const after = words.slice(1);
    if (ghApiReadsOnly(after)) return null;
    const number = after.flatMap((word) => ENDPOINT_NUMBER.exec(word.text)?.[1] ?? [])[0];
    return number === undefined ? "forge api" : `forge ${number}`;
  }
  if (sub === undefined || GH_WRITES[group.text]?.has(sub.text) !== true) return null;
  // A pull request is an issue on the forge, so both share one number.
  const number = /(?:^|\/)#?(\d{1,7})$/u.exec(operand(rest))?.[1];
  if (group.text === "pr" || group.text === "issue")
    return `forge ${sub.text === "create" ? "create" : (number ?? "current")}`;
  return `forge ${group.text}`;
}

function lervoTarget(words: readonly ShellWord[]): string | null {
  const texts = words.map((word) => word.text);
  const [group, sub, third] = texts;
  if (group === "upgrade" && texts.includes("--apply")) {
    const root = texts.indexOf("--root");
    return `lervo upgrade ${root === -1 ? "" : (texts[root + 1] ?? "")}`;
  }
  if (group === "host" && sub === "upgrade" && texts.includes("--apply"))
    return "lervo host upgrade";
  if (group === "repository" && (sub === "hold" || sub === "release")) return `lervo ${sub}`;
  // `plan add` records something for later: agents that only talk do it too, so it is a look.
  if (group === "plan" && sub !== undefined && PLAN_WRITES.has(sub))
    return `lervo plan ${third ?? ""}`;
  return null;
}

/**
 * What `command` changed and looked at, when the line succeeded. A change the line's success does
 * not prove, such as one before a `;`, is only a look.
 */
export function shellCommandReport(command: string): ShellCommandReport {
  const commands = shellListedCommands(command);
  if (commands === null) return { targets: [], looked: true, unread: true };
  const proven = provenCommands(commands);
  const targets = new Set<string>();
  let looked = false;
  for (const [index, { words }] of commands.entries()) {
    const invoked = invokedWords(words);
    const program = invoked?.[0];
    if (invoked === null || invoked === undefined || program === undefined || program.dynamic) {
      looked = true;
      continue;
    }
    const name = program.text.slice(program.text.lastIndexOf("/") + 1);
    const after = invoked.slice(1);
    if (IDLE.has(name)) continue;
    const harmless = after.some((word) => HARMLESS.has(word.text));
    if (name === "lervo") {
      const named = after.map((word) => word.text);
      if (LERVO_BOOKKEEPING.has(`${named[0] ?? ""} ${named[1] ?? ""}`)) continue;
      const target = harmless ? null : lervoTarget(after);
      if (target !== null && proven.has(index)) targets.add(target);
      else looked = true;
      continue;
    }
    const target = name === "gh" && !harmless ? ghTarget(after) : null;
    if (target !== null && proven.has(index)) targets.add(target);
    else looked = true;
  }
  return { targets: [...targets], looked, unread: false };
}
