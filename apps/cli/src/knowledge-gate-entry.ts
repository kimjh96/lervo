// What `dist/bin.js` loads for `lervo knowledge gate`, in place of the whole CLI (pli_a46381fb).
// Lervo's Git hooks wait two seconds for the gate, and loading every command's code took most of
// its time: on a busy Mac the check was out of time before it began. It names what an ordinary
// command's start uses (`main.ts`), so the gate starts as every command does. An import added here
// is loaded at every commit and push; the build refuses one that pulls the whole CLI in.
import { availableParallelism, loadavg } from "node:os";
import { resolve } from "node:path";

import { terminalHookRuntimeStorePath } from "@lervo/repository-knowledge";

import { failedOpenReplayKind } from "./knowledge-failed-open-marker.js";
import { GATE_WORK_UNTIL_MS, runKnowledgeGate } from "./knowledge-gate-command.js";
import {
  gateLaunchedAt,
  gateTimesUnwritten,
  knowledgeGateTimes,
  KNOWLEDGE_GATE_TIMES_DIRECTORY,
  type GateProcessTimes,
} from "./knowledge-gate-times.js";
import type { CliIo } from "./types.js";

const STANDARD_OUTPUT = 1;
/** Read as the modules finish loading, before anything here can write to the gate's output. */
const launchedAt = gateLaunchedAt(STANDARD_OUTPUT);
const loaded = processTimes();

/** The time since this process started and the CPU time it used, both in milliseconds. */
function processTimes(): GateProcessTimes {
  const used = process.cpuUsage();
  return { ms: performance.now(), cpuMs: (used.user + used.system) / 1_000 };
}

export { runWithCheckoutLervoShared } from "./checkout-lervo-command.js";
export { ensureStartupHostTerminalRuntime } from "./terminal-runtime.js";

/** Runs `lervo knowledge gate` with the process's whole argument list, as `runCli` would. */
export async function runCli(args: string[], io: CliIo): Promise<number> {
  const times = knowledgeGateTimes({
    directory: resolve(terminalHookRuntimeStorePath(), KNOWLEDGE_GATE_TIMES_DIRECTORY),
    startedAt: performance.timeOrigin,
    launchedAt,
    loaded,
    processTimes,
    loadPerCore: () => loadavg()[0]! / availableParallelism(),
  });
  times.reached("entered");
  try {
    return await runKnowledgeGate(
      args.slice(2),
      io,
      process.env,
      new Date(),
      GATE_WORK_UNTIL_MS,
      times,
    );
  } finally {
    times.reached("finished");
    await times
      .write()
      .catch((error: unknown) => io.stderr(gateTimesUnwritten(failedOpenReplayKind(error))));
  }
}
