// The replaced shell command for a heavy check (ADR-0717): it takes a host check slot first and
// runs the original only once the slot is held. The shell runs the original unchanged, so its
// working directory, functions, and exit status stay the session's own.
import { heavyCheckCommand } from "./heavy-check-shape.js";

/** The exit status of a wait that gave up: the command did not run. */
export const CHECK_SLOT_GAVE_UP_STATUS = 75;
/** How long a call with no timeout, such as one in the background, waits for a slot. */
const BACKGROUND_WAIT_SECONDS = 30 * 60;
/** The shortest wait the hook gives, so a short timeout still leaves a moment in line. */
const MINIMUM_WAIT_SECONDS = 5;
/** What marks a command that already takes a slot, typed by an agent or replaced before. */
const ACQUIRE_MARK = "check-slots acquire";

/** Half the call's timeout, so the command keeps the other half; 30 minutes without one. */
export function checkSlotWaitSeconds(timeoutMs: number | null): number {
  if (timeoutMs === null) return BACKGROUND_WAIT_SECONDS;
  return Math.max(MINIMUM_WAIT_SECONDS, Math.floor(timeoutMs / 2000));
}

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * What the shell does when the slot step fails: a wait that gave up (75) or a signal (128 and
 * above) stops the command, and any other failure, such as a runtime an upgrade pruned (1) or one
 * that failed its integrity check (2), runs it with a line saying it has no slot, since a slot
 * that cannot be taken must not stop the check. `$?` is the slot step's status on entry. A stop
 * ends with that status, so the hook's 75 and a signal's 128 + n reach the caller; the line's
 * `printf` cannot stop the command, since a closed stderr must not skip the check (Bora, #1485).
 */
const UNSLOTTED_UNLESS_STOPPED = `{ __lervo_slot=$?; if [ "$__lervo_slot" -ne ${CHECK_SLOT_GAVE_UP_STATUS} ] && [ "$__lervo_slot" -lt 128 ]; then printf '%s\\n' "Lervo could not take a host check slot (exit $__lervo_slot), so this command runs without a slot." >&2 || :; else (exit "$__lervo_slot"); fi; }`;

/** The program that takes the slot: the hook runtime's own Node and entry, the same version. */
export interface CheckSlotRuntime {
  readonly node: string;
  readonly entry: string;
}

export type HeavyCheckRewrite =
  | { kind: "none" }
  | { kind: "rewrite"; command: string; context: string; waitSeconds: number }
  | { kind: "unslotted"; context: string };

const unslotted = (reason: string): HeavyCheckRewrite => ({
  kind: "unslotted",
  context: `Lervo did not cap this heavy check: ${reason}, so it runs without a host check slot (ADR-0717).`,
});

/**
 * What the pre-tool hook does with a shell command: nothing for a light one or one that already
 * takes a slot, and the replaced command for a heavy one. A heavy check it cannot replace gets a
 * context line saying it runs without a slot: one that also runs other commands, which could keep
 * the slot as long as they run; one in a permission mode where the provider refuses the replaced
 * shape; and one without the runtime to take the slot. A command that ends in a line continuation
 * is left alone, since the closing brace would join its last line.
 */
export function heavyCheckRewrite(input: {
  command: string;
  timeoutMs: number | null;
  /** Null when the provider runs the replaced command in this session's permission mode. */
  permissionRefusal: string | null;
  /** Finds the runtime that takes the slot; asked only for a command the hook would replace. */
  locateRuntime: () => CheckSlotRuntime | null;
}): HeavyCheckRewrite {
  const { command } = input;
  if (command.includes(ACQUIRE_MARK) || /\\\s*$/u.test(command)) return { kind: "none" };
  const heavy = heavyCheckCommand(command);
  if (heavy === null) return { kind: "none" };
  if (!heavy.checkOnly)
    return unslotted("the command also runs something that is not a check and may outlive it");
  if (input.permissionRefusal !== null) return unslotted(input.permissionRefusal);
  const runtime = input.locateRuntime();
  if (runtime === null)
    return unslotted("this hook does not know the Lervo runtime that holds slots");
  const waitSeconds = checkSlotWaitSeconds(input.timeoutMs);
  return {
    kind: "rewrite",
    command: `${quoted(runtime.node)} ${quoted(runtime.entry)} ${ACQUIRE_MARK} --shell-pid $$ --max-wait-seconds ${waitSeconds} || ${UNSLOTTED_UNLESS_STOPPED} && {\n${command}\n}`,
    context: `Lervo runs this heavy check under a host check slot (ADR-0717): the command first waits up to ${waitSeconds}s for a slot, then runs unchanged, and the call's timeout grows by that wait as far as the provider allows. A wait that gives up exits ${CHECK_SLOT_GAVE_UP_STATUS} and runs nothing. See \`lervo host check-slots status\`.`,
    waitSeconds,
  };
}
