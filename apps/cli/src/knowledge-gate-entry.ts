// What `dist/bin.js` loads for `lervo knowledge gate`, in place of the whole CLI (pli_a46381fb).
// Lervo's Git hooks wait two seconds for the gate, and loading every command's code took most of
// its time: on a busy Mac the check was out of time before it began. It names what an ordinary
// command's start uses (`main.ts`), so the gate starts as every command does. An import added here
// is loaded at every commit and push; the build refuses one that pulls the whole CLI in.
import { GATE_WORK_UNTIL_MS, runKnowledgeGate } from "./knowledge-gate-command.js";
import type { CliIo } from "./types.js";

export { runWithCheckoutLervoShared } from "./checkout-lervo-command.js";
export { ensureStartupHostTerminalRuntime } from "./terminal-runtime.js";

/** Runs `lervo knowledge gate` with the process's whole argument list, as `runCli` would. */
export function runCli(args: string[], io: CliIo): Promise<number> {
  return runKnowledgeGate(args.slice(2), io, process.env, new Date(), GATE_WORK_UNTIL_MS);
}
