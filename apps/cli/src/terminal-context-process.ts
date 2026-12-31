// How a process that answers hooks starts: the host's context server, and each lane it runs. An
// agent waits for its answer, and so does whoever reads the agent, so on macOS it is scheduled as
// an application is and not as one more command beside the checks and builds that keep the Mac
// busy (ADR-1157). A child does not inherit the band, so what such a process starts itself, such
// as Git, stays where a command is, and a lane has to be put there on its own.
import { spawn, type ChildProcess } from "node:child_process";

import { programInBand, type ProgramCall } from "@lervo/node-work-admission";

import { TERMINAL_CONTEXT_LANE_FLAG } from "./terminal-context-lanes.js";
import { TERMINAL_CONTEXT_SERVER_MODE } from "./terminal-context-request.js";

/** The call that starts the server of the runtime at `entry`, or its lane `lane`. */
export function terminalContextProcessCall(
  entry: string,
  lane: number | null,
  platform: NodeJS.Platform = process.platform,
): ProgramCall {
  const args = [entry, TERMINAL_CONTEXT_SERVER_MODE];
  if (lane !== null) args.push(TERMINAL_CONTEXT_LANE_FLAG, String(lane));
  return programInBand({ command: process.execPath, args }, "application", platform);
}

/**
 * Starts that process in the terminal hook runtime store. A crash's trace reaches the host's log;
 * the process never writes a request there. The channel carries a lane's requests and their
 * connections, and lets the process exit when the one that started it dies.
 */
export function startTerminalContextProcess(
  { entry, lane }: { entry: string; lane: number | null },
  { store, environment }: { store: string; environment: NodeJS.ProcessEnv },
): ChildProcess {
  const { command, args } = terminalContextProcessCall(entry, lane);
  return spawn(command, args, {
    cwd: store,
    env: environment,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
}
