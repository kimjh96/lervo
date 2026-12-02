// What a turn changed outside its conversation (Lervo ADE rooms, "Bounds"), read from the tool
// calls the turn made and that succeeded, never from what its message says. A call counts only when
// it is known to change something others see; a read, the agent's own bookkeeping, a message to
// another agent, and a command this reader does not know count as nothing.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";
import { invokedWords, shellSimpleCommands } from "@lervo/repository-knowledge";

/** The targets one turn keeps at most. */
export const TURN_WORK_LIMIT = 64;

/** The `gh` calls that change the forge, by command group. */
const GH_WORK: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(["close", "comment", "create", "edit", "merge", "ready", "reopen", "review"]),
  issue: new Set(["close", "comment", "create", "edit", "reopen"]),
  release: new Set(["create", "delete", "edit", "upload"]),
  run: new Set(["cancel", "rerun"]),
  workflow: new Set(["run"]),
};
/** Options that make a call open a browser, print help, or change nothing. */
const GH_IDLE_OPTIONS = new Set(["--help", "--web", "-w", "--dry-run"]);
const NUMBERED = /^(?:#|https?:\/\/\S+\/(?:pull|issues|runs)\/)?(\d{1,12})(?:[/?#]\S*)?$/u;

/**
 * Lervo commands that change state others see. Not here, so they count as nothing: the agent's own
 * bookkeeping (`workstream`, `terminal`), and messages (`workspace send`, `workspace start`).
 */
const LERVO_WORK: ReadonlySet<string> = new Set([
  "plan add",
  "plan start",
  "plan done",
  "plan cancel",
  "plan move",
  "plan supersede",
  "repository hold",
  "repository release",
  "agent hire",
  "agent role",
  "agent status",
]);
/** Lervo commands that only plan unless they are told to apply. */
const LERVO_APPLIES: ReadonlySet<string> = new Set(["upgrade", "host upgrade"]);

interface Word {
  readonly text: string;
  readonly dynamic: boolean;
}

/** The target of a `gh` call that changes the forge, from the words after `gh`, or null. */
function ghWork(words: readonly Word[]): string | null {
  const [group, action, ...rest] = words;
  if (group === undefined || action === undefined || group.dynamic || action.dynamic) return null;
  if (GH_WORK[group.text]?.has(action.text) !== true) return null;
  if (rest.some((word) => GH_IDLE_OPTIONS.has(word.text))) return null;
  // Options' values are not told from operands here: only a number or a forge URL names a target.
  // Pull requests and issues share their numbers, so a target is the number alone.
  const number = rest
    .map((word) => (word.dynamic ? null : NUMBERED.exec(word.text)))
    .find((match) => match !== null)?.[1];
  return number === undefined ? `gh ${group.text}` : `gh #${number}`;
}

/** The target of a Lervo command that changes state others see, from the words after `lervo`. */
function lervoWork(words: readonly Word[]): string | null {
  const texts = words.map((word) => (word.dynamic ? "" : word.text));
  if (texts.includes("--help") || texts.includes("--dry-run")) return null;
  const pair = texts.slice(0, 2).join(" ");
  if (LERVO_WORK.has(pair)) return `lervo ${texts[0]}`;
  const applied = [pair, texts[0]].find((name) => name !== undefined && LERVO_APPLIES.has(name));
  return applied !== undefined && texts.includes("--apply") ? `lervo ${applied}` : null;
}

/** The targets a shell command line changed; none for a line that cannot be read exactly. */
export function commandWork(command: string): string[] {
  const found = (shellSimpleCommands(command) ?? []).flatMap((words): (string | null)[] => {
    const invoked = invokedWords(words);
    const program = invoked?.[0];
    if (invoked === null || program === undefined || program.dynamic) return [];
    const name = program.text.slice(program.text.lastIndexOf("/") + 1);
    if (name === "gh") return [ghWork(invoked.slice(1))];
    return name === "lervo" ? [lervoWork(invoked.slice(1))] : [];
  });
  return [...new Set(found.filter((target): target is string => target !== null))];
}

/** The targets one decoded event shows its agent changed. */
export function eventWork(event: HostedDecodedEvent): string[] {
  if (event.kind !== "item" || event.content.kind !== "tool_activity") return [];
  const { status, detail, command } = event.content;
  if (status !== "succeeded") return [];
  if (command !== undefined) return commandWork(command);
  // A file the call changed. Only one in the agent's own worktree shows as a relative path.
  if (detail?.subject.kind !== "path" || detail.preview?.format !== "diff") return [];
  return /^[~/]/u.test(detail.subject.text) ? [] : [`file ${detail.subject.text}`];
}
