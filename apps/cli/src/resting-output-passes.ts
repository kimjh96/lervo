// When the resident core tidies the places of agents: the finished worktrees inside them (ADR-0962),
// then the output in those at rest (ADR-0888). It does so once a place can have come to rest, as a
// low-priority process of its own, so that reading and removing never holds up the core.
import { spawn } from "node:child_process";
import { constants, homedir, setPriority } from "node:os";

/** `lervo application <this>`: one pass, whose outcome is one line of JSON. */
export const RESTING_OUTPUT_ACTION = "bound-resting-output";
/** A pass that takes longer is stopped; what it cleared by then stays cleared. */
const MAXIMUM_PASS_MS = 30 * 60 * 1000;
const MAXIMUM_OUTCOME_CHARACTERS = 4096;
/**
 * The least time between the starts of two passes. A pass reads every place on the host for a few
 * minutes at most, so this keeps its share of the machine small however often sessions end.
 */
const PASS_GAP_MS = 60 * 60 * 1000;

/** Runs one pass and resolves with the outcome it printed. */
export function startRestingOutputPass(): Promise<string> {
  return new Promise((resolve, reject) => {
    const entry = process.env.LERVO_CLI_ENTRY ?? process.argv[1];
    if (entry === undefined) throw new Error("no_cli_entry");
    const child = spawn(process.execPath, [entry, "application", RESTING_OUTPUT_ACTION], {
      // Outside every worktree, so the pass itself never reads as someone at work in one.
      cwd: homedir(),
      // A look at a worktree must not write its Git index, whose time says when someone last used it.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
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

/**
 * When the pass that printed `outcome` says the next place can have rested, or null without one. A
 * line that cannot be read says nothing about the places, so another pass is wanted now.
 */
function wantedAfter(outcome: string): number | null {
  try {
    const { restsAt } = JSON.parse(outcome) as { restsAt?: unknown };
    return typeof restsAt === "number" && Number.isFinite(restsAt) ? restsAt : null;
  } catch {
    return Date.now();
  }
}

/**
 * Starts a pass when a place can have come to rest: once a session ended, and at the time the last
 * pass gave for a place that had been used too recently. Nothing is armed once no such place is
 * left. A pass that failed did not answer for the places, so it is wanted again.
 */
export class RestingOutputPasses {
  private startedAt: number | null = null;
  private running = false;
  /** The next pass, when one is wanted. While a pass runs it has no timer yet. */
  private next: { readonly at: number; readonly timer: NodeJS.Timeout | null } | null = null;

  constructor(
    private readonly start: () => Promise<string>,
    private readonly report: (message: string) => void,
  ) {}

  sessionEnded(): void {
    this.want(Date.now());
  }

  /** Has a pass start at `at`, or as soon after it as the gap between passes allows. */
  private want(at: number): void {
    const due = this.startedAt === null ? at : Math.max(at, this.startedAt + PASS_GAP_MS);
    if (this.next !== null && this.next.at <= due) return;
    if (this.next?.timer) clearTimeout(this.next.timer);
    this.next = { at: due, timer: this.running ? null : this.arm(due) };
  }

  private arm(due: number): NodeJS.Timeout {
    // It never keeps the core alive.
    return setTimeout(() => this.pass(), Math.max(0, due - Date.now())).unref();
  }

  private pass(): void {
    this.next = null;
    this.running = true;
    this.startedAt = Date.now();
    void this.start()
      .then(
        (outcome) => {
          this.report(`resting_output ${outcome}`);
          const wanted = wantedAfter(outcome);
          if (wanted !== null) this.want(wanted);
        },
        (error: unknown) => {
          this.report(
            `resting_output_failed ${error instanceof Error ? error.message : "unknown"}`,
          );
          this.want(Date.now());
        },
      )
      .finally(() => {
        this.running = false;
        if (this.next !== null) this.next = { at: this.next.at, timer: this.arm(this.next.at) };
      });
  }
}
