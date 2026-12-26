// What one look of the work room cost (pli_0f27aa00). A look reads every repository's records on
// every record change, and nothing said how long that took: pli_f3a66916 could only infer 17-23
// seconds per queued step. Each look now says its time and what it read, and the time of each of
// its steps summed over the repositories it read, so the step that costs is named (pli_48ffcee4).
// A look runs in parts (ADR-0873), so it also says the longest one: what a turn's end can wait for.
import { StepTimes } from "./work-step-times.js";

/** The steps a look takes in each repository it reads, in their order. */
export const LOOK_STEPS = [
  "read",
  "landed_waits",
  "waits_run_out",
  "handed_runs",
  "runners",
  "close_landed",
  "delegate",
  "calls",
] as const;
export type LookStep = (typeof LOOK_STEPS)[number];

/** What one look of the room read, and how long it took by the clock the room is given. */
export interface WorkLook {
  /** The time its parts worked, never the time between them, whether it gave out calls or failed. */
  readonly tookMs: number;
  /**
   * Of that, the time to settle the turns cut off before and the held ends that kept calls back;
   * null when that failed, or when the repositories could not be listed.
   */
  readonly settleMs: number | null;
  /** The time of its longest part, which is what a step behind it can wait for. */
  readonly longestMs: number;
  /** The repositories whose records the look read. */
  readonly repositories: number;
  /** The repositories it did not read, because they rested (ADR-0980). */
  readonly resting: number;
  /** The repositories it gave nothing for, because their cut-off turns were not settled yet. */
  readonly held: number;
  /** The calls it gave out. */
  readonly given: number;
  /** Each step's time, summed over the repositories read. */
  readonly steps: Readonly<Record<LookStep, number>>;
  /** The time of the steps of the repository whose steps took longest. */
  readonly slowestMs: number;
}

/** Times one look by the room's clock, part by part. */
export class LookCost {
  private readonly steps: StepTimes<LookStep>;
  private readonly byRepository = new Map<string, number>();
  private tookMs = 0;
  private longestMs = 0;
  private settleMs: number | null = 0;

  constructor(private readonly now: () => string) {
    this.steps = new StepTimes(LOOK_STEPS, now);
  }

  /** Runs one part of the look and counts its time. */
  async part<T>(run: () => Promise<T>): Promise<T> {
    const started = this.at();
    try {
      return await run();
    } finally {
      const ms = this.at() - started;
      this.tookMs += ms;
      this.longestMs = Math.max(this.longestMs, ms);
    }
  }

  /** Runs what must be settled before a repository gives out calls; a failure is said as one. */
  async settling<T>(run: () => Promise<T>): Promise<T> {
    const started = this.at();
    try {
      const settled = await run();
      if (this.settleMs !== null) this.settleMs += this.at() - started;
      return settled;
    } catch (error) {
      this.settleMs = null;
      throw error;
    }
  }

  /** Runs one step in a repository and counts its time for both, a step that fails too. */
  async time<T>(root: string, step: LookStep, run: () => Promise<T>): Promise<T> {
    const before = this.steps.sum();
    try {
      return await this.steps.time(step, run);
    } finally {
      const ms = this.steps.sum() - before;
      this.byRepository.set(root, (this.byRepository.get(root) ?? 0) + ms);
    }
  }

  read(): Pick<WorkLook, "tookMs" | "settleMs" | "longestMs" | "steps" | "slowestMs"> {
    const { tookMs, settleMs, longestMs } = this;
    const slowestMs = Math.max(0, ...this.byRepository.values());
    return { tookMs, settleMs, longestMs, steps: this.steps.read(), slowestMs };
  }

  private at(): number {
    return Date.parse(this.now());
  }
}

/** The resident log's line for one look: counts and times only, never a path or a record. */
export function workLookLine(look: WorkLook): string {
  const { tookMs, settleMs, longestMs, repositories, resting, held, given, steps, slowestMs } =
    look;
  return [
    `work_look took_ms=${tookMs}`,
    `settle_ms=${settleMs ?? "failed"}`,
    `longest_ms=${longestMs}`,
    `repositories=${repositories}`,
    `resting=${resting}`,
    `held=${held}`,
    `given=${given}`,
    `slowest_ms=${slowestMs}`,
    ...LOOK_STEPS.map((step) => `${step}_ms=${steps[step]}`),
  ].join(" ");
}
