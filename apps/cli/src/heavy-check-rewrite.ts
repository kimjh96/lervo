// The replaced shell command for a heavy check (ADR-0717): it takes a host check slot first and
// runs the original only once the slot is held. The shell runs the original unchanged, so its
// working directory, functions, and exit status stay the session's own.
import { join } from "node:path";

import { heavyCheckShape } from "./heavy-check-shape.js";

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

export type HeavyCheckRewrite =
  | { kind: "none" }
  | { kind: "rewrite"; command: string; context: string }
  | { kind: "unslotted"; context: string };

/**
 * What the pre-tool hook does with a shell command: nothing for a light one or one that already
 * takes a slot; the replaced command for a heavy one; or, without a `lervo` CLI to take the slot,
 * a context line saying the check runs without one. A command that ends in a line continuation
 * is left alone, since the closing brace would join its last line.
 */
export function heavyCheckRewrite(input: {
  command: string;
  timeoutMs: number | null;
  /** Finds the `lervo` CLI; asked only for a heavy command. */
  locateCli: () => string | null;
}): HeavyCheckRewrite {
  const { command } = input;
  if (command.includes(ACQUIRE_MARK) || /\\\s*$/u.test(command)) return { kind: "none" };
  if (heavyCheckShape(command) === null) return { kind: "none" };
  const cliPath = input.locateCli();
  if (cliPath === null)
    return {
      kind: "unslotted",
      context:
        "Lervo could not cap this heavy check: no `lervo` CLI is on this session's PATH, so it runs without a host check slot.",
    };
  const waitSeconds = checkSlotWaitSeconds(input.timeoutMs);
  return {
    kind: "rewrite",
    command: `${quoted(cliPath)} host ${ACQUIRE_MARK} --shell-pid $$ --max-wait-seconds ${waitSeconds} && {\n${command}\n}`,
    context: `Lervo runs this heavy check under a host check slot (ADR-0717): the command first waits up to ${waitSeconds}s for a slot, then runs unchanged. A wait that gives up exits ${CHECK_SLOT_GAVE_UP_STATUS} and runs nothing. See \`lervo host check-slots status\`.`,
  };
}

/**
 * The first `lervo` that `isExecutable` accepts, as an absolute path: on `pathEnvironment`, then
 * in `~/.local/bin`, where the host upgrade links it (ADR-0571). A served hook runs in the context
 * server, whose `PATH` may not be the session's.
 */
export function findLervoCli(input: {
  pathEnvironment: string | undefined;
  homeDirectory: string;
  isExecutable: (path: string) => boolean;
}): string | null {
  const directories = [
    ...(input.pathEnvironment ?? "").split(":"),
    join(input.homeDirectory, ".local", "bin"),
  ];
  for (const directory of directories) {
    if (!directory.startsWith("/")) continue;
    const candidate = join(directory, "lervo");
    if (input.isExecutable(candidate)) return candidate;
  }
  return null;
}
