// Where a `lervo` command that an agent waits for is scheduled on a busy Mac (ADR-1208). A shell's
// command stands in one line with every check and build on the host, so a command that needs 0.2 s
// of a core waited seconds for its turns. The entry restarts such a command once, as the same
// process, where an application is scheduled. This runs in the entry, before the CLI loads, so it
// imports Node and the band only.
import { accessSync, constants } from "node:fs";
import { availableParallelism, loadavg } from "node:os";

import { programInBand, type ProgramCall } from "@lervo/node-work-admission";

import { BACKGROUND_MARK } from "./background-mark.js";

/** The first words of a command. `alone` leaves out the longer commands that start with them. */
interface WaitedCommand {
  readonly words: readonly string[];
  readonly alone?: true;
}

/**
 * The commands an agent runs many times a day and waits for, each of which answers from kept state
 * for a fraction of a second of CPU time. One whose work grows with the repository, such as
 * `knowledge lint` or `knowledge query`, is left out: it would hold a core an application wants.
 */
export const WAITED_COMMANDS: readonly WaitedCommand[] = [
  { words: ["agent", "memory", "recall"] },
  { words: ["agent", "memory", "show"] },
  { words: ["knowledge", "ack"] },
  { words: ["knowledge", "duties"] },
  { words: ["knowledge", "rules"], alone: true },
  { words: ["knowledge", "rules", "show"] },
  { words: ["work", "approved"] },
  { words: ["work", "ask"] },
  { words: ["work", "assign"] },
  { words: ["work", "done"] },
  { words: ["work", "drop"] },
  { words: ["work", "list"] },
  { words: ["work", "next"] },
  { words: ["work", "return"] },
  { words: ["work", "wait"] },
  { words: ["workstream", "current"] },
  { words: ["workstream", "update"] },
];

/** Names the process that was restarted, so it is not restarted again; its children have other IDs. */
export const BAND_ENTERED_VARIABLE = "LERVO_BAND_ENTERED";

/**
 * Where a path names an open file of this process, as a shell's `<(...)` does. Node closes every file
 * it inherited beyond the standard three when it is replaced, so a command given one would not find it.
 */
const OPEN_FILES_DIRECTORY = "/dev/fd/";

/** What the decision reads of the process and its host. */
export interface WaitedCommandHost {
  readonly platform: NodeJS.Platform;
  readonly pid: number;
  readonly environment: NodeJS.ProcessEnv;
  /** The load average of the last minute, and the cores it is shared by. */
  readonly load: number;
  readonly cores: number;
  /** Whether this Node can replace its own process (22.15 and later), and may run `program`. */
  readonly canReplace: (program: string) => boolean;
}

function isWaitedCommand(args: readonly string[]): boolean {
  return WAITED_COMMANDS.some(({ words, alone }) => {
    if (!words.every((word, index) => args[index] === word)) return false;
    const following = args[words.length];
    return alone !== true || following === undefined || following.startsWith("-");
  });
}

function runsInBackground(environment: NodeJS.ProcessEnv): boolean {
  return Object.entries(BACKGROUND_MARK).every(([name, value]) => environment[name] === value);
}

/**
 * The call that restarts `node` with `args` in an application's band, or null when the process goes
 * on as it is: nobody waits for the command, the host has a core for it, an argument names a file the
 * restart would close, the process was restarted already, or this platform or this Node has no such
 * restart.
 */
export function waitedCommandCall(
  node: ProgramCall,
  args: readonly string[],
  host: WaitedCommandHost,
): ProgramCall | null {
  if (!isWaitedCommand(args) || host.load <= host.cores) return null;
  if (runsInBackground(host.environment)) return null;
  if (args.some((argument) => argument.includes(OPEN_FILES_DIRECTORY))) return null;
  if (host.environment[BAND_ENTERED_VARIABLE] === String(host.pid)) return null;
  const call = programInBand(
    { command: node.command, args: [...node.args, ...args] },
    "application",
    host.platform,
  );
  return call.command !== node.command && host.canReplace(call.command) ? call : null;
}

/** `process.execve` of Node 22.15 and later, which the types of the oldest supported Node leave out. */
type ReplaceProcess = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => never;
const { execve: replaceProcess } = process as { readonly execve?: ReplaceProcess };

function canReplaceProcess(program: string): boolean {
  if (replaceProcess === undefined) return false;
  try {
    // `execve` ends the process when the program cannot start, so it is looked at before.
    accessSync(program, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Restarts this process as `waitedCommandCall` says, and returns only when it goes on as it is. The
 * process keeps its ID, its terminal, and its three standard streams, so whoever started it sees one
 * command.
 */
export function enterWaitedCommandBand(args: readonly string[]): void {
  const call = waitedCommandCall(
    { command: process.execPath, args: [...process.execArgv, process.argv[1]!] },
    args,
    {
      platform: process.platform,
      pid: process.pid,
      environment: process.env,
      load: loadavg()[0]!,
      cores: availableParallelism(),
      canReplace: canReplaceProcess,
    },
  );
  if (call === null || replaceProcess === undefined) {
    delete process.env[BAND_ENTERED_VARIABLE];
    return;
  }
  replaceProcess(call.command, [call.command, ...call.args], {
    ...process.env,
    [BAND_ENTERED_VARIABLE]: String(process.pid),
  });
}
