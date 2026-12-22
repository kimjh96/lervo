// When the resident core looks at the output in resting places (ADR-0888): after a session ended,
// as a low-priority process of its own, so that reading and removing never holds up the core.
import { spawn } from "node:child_process";
import { constants, homedir, setPriority } from "node:os";

import { RESTING_OUTPUT_LIMITS } from "./resting-output.js";

/** `lervo application <this>`: one pass, whose outcome is one line of JSON. */
export const RESTING_OUTPUT_ACTION = "bound-resting-output";
/** A pass that takes longer is stopped; what it cleared by then stays cleared. */
const MAXIMUM_PASS_MS = 30 * 60 * 1000;
const MAXIMUM_OUTCOME_CHARACTERS = 4096;

/** Runs one pass and resolves with the outcome it printed. */
export function startRestingOutputPass(): Promise<string> {
  return new Promise((resolve, reject) => {
    const entry = process.env.LERVO_CLI_ENTRY ?? process.argv[1];
    if (entry === undefined) throw new Error("no_cli_entry");
    const child = spawn(process.execPath, [entry, "application", RESTING_OUTPUT_ACTION], {
      // Outside every worktree, so the pass itself never reads as someone at work in one.
      cwd: homedir(),
      stdio: ["ignore", "pipe", "ignore"],
      timeout: MAXIMUM_PASS_MS,
    });
    child.once("spawn", () => {
      try {
        // The Git, `du`, and `lsof` processes the pass starts inherit it.
        if (child.pid !== undefined) setPriority(child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // The pass ended already.
      }
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output = `${output}${text}`.slice(0, MAXIMUM_OUTCOME_CHARACTERS);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(signal === null ? `exit_${code}` : `stopped_${signal}`));
    });
  });
}

export class RestingOutputPasses {
  private startedAt: number | null = null;
  private running = false;

  constructor(
    private readonly start: () => Promise<string>,
    private readonly report: (message: string) => void,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * Starts a pass unless one runs or started within the rest time: no place that was in use at the
   * last pass can have rested long enough before that.
   */
  sessionEnded(): void {
    if (this.running) return;
    if (this.startedAt !== null && this.now() - this.startedAt < RESTING_OUTPUT_LIMITS.restMs)
      return;
    this.running = true;
    this.startedAt = this.now();
    void this.start()
      .then(
        (outcome) => this.report(`resting_output ${outcome}`),
        (error: unknown) =>
          this.report(
            `resting_output_failed ${error instanceof Error ? error.message : "unknown"}`,
          ),
      )
      .finally(() => {
        this.running = false;
      });
  }
}
