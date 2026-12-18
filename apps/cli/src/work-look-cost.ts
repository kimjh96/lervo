// What one look of the work room cost (pli_0f27aa00). A look reads every repository's records on
// every record change, and nothing said how long that took: pli_f3a66916 could only infer 17-23
// seconds per queued step. Each look now says its time and what it read, and the time of each of
// its steps summed over the repositories it read, so the step that costs is named (pli_48ffcee4).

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
  /** From the look's start to its end, whether it gave out calls or failed. */
  readonly tookMs: number;
  /** From the look's start until the turns cut off before were settled; null when that failed. */
  readonly settleMs: number | null;
  /** The repositories whose records the look read. */
  readonly repositories: number;
  /** The repositories it did not read, because their cut-off turns were not settled yet. */
  readonly held: number;
  /** The calls it gave out. */
  readonly given: number;
  /** Each step's time, summed over the repositories read. */
  readonly steps: Readonly<Record<LookStep, number>>;
  /** The time of the steps of the repository whose steps took longest. */
  readonly slowestMs: number;
}

/** What the repositories of one look read and gave out, with the time of each step. */
export interface LookRead {
  readonly repositories: number;
  readonly held: number;
  readonly given: number;
  readonly steps: Readonly<Record<LookStep, number>>;
  readonly slowestMs: number;
}

const noSteps = (): Record<LookStep, number> =>
  Object.fromEntries(LOOK_STEPS.map((step) => [step, 0])) as Record<LookStep, number>;

/** Nothing read: the look ended before it read any repository. */
const NOTHING_READ: LookRead = {
  repositories: 0,
  held: 0,
  given: 0,
  steps: noSteps(),
  slowestMs: 0,
};

/** Times each step of one look by the room's clock, summed over repositories, and the slowest one. */
export class LookSteps {
  private readonly totals = noSteps();
  /** The time of the steps of the repository being read. */
  private current = 0;
  private slowest = 0;

  constructor(private readonly now: () => string) {}

  /** The look turns to the next repository; the one before it is done. */
  nextRepository(): void {
    this.slowest = Math.max(this.slowest, this.current);
    this.current = 0;
  }

  /** Runs one step and counts its time, a step that fails too. */
  async time<T>(step: LookStep, run: () => Promise<T>): Promise<T> {
    const started = Date.parse(this.now());
    try {
      return await run();
    } finally {
      const ms = Date.parse(this.now()) - started;
      this.totals[step] += ms;
      this.current += ms;
    }
  }

  /** Each step's time so far, and the slowest repository's. */
  read(): Pick<LookRead, "steps" | "slowestMs"> {
    return { steps: { ...this.totals }, slowestMs: Math.max(this.slowest, this.current) };
  }
}

/** Times one look by the room's clock, from its start. */
export class LookTimer {
  private readonly started: number;
  private settleMs: number | null = null;

  constructor(private readonly now: () => string) {
    this.started = Date.parse(now());
  }

  /** The turns cut off before are settled; the look reads the records next. */
  settled(): void {
    this.settleMs = this.since();
  }

  /** The look ended: what it read and gave out, or nothing when settling failed. */
  ended(read: LookRead = NOTHING_READ): WorkLook {
    return { tookMs: this.since(), settleMs: this.settleMs, ...read };
  }

  private since(): number {
    return Date.parse(this.now()) - this.started;
  }
}

/** The resident log's line for one look: counts and times only, never a path or a record. */
export function workLookLine(look: WorkLook): string {
  const { tookMs, settleMs, repositories, held, given, steps, slowestMs } = look;
  return [
    `work_look took_ms=${tookMs}`,
    `settle_ms=${settleMs ?? "failed"}`,
    `repositories=${repositories}`,
    `held=${held}`,
    `given=${given}`,
    `slowest_ms=${slowestMs}`,
    ...LOOK_STEPS.map((step) => `${step}_ms=${steps[step]}`),
  ].join(" ");
}
