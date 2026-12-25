// The time each named step of one piece of work took, by the clock the work room is given. A look
// and a turn's end both say where their time went (pli_48ffcee4, pli_8dca1c5b).
export class StepTimes<Step extends string> {
  private readonly totals: Record<Step, number>;

  constructor(
    steps: readonly Step[],
    private readonly now: () => string,
  ) {
    this.totals = Object.fromEntries(steps.map((step) => [step, 0])) as Record<Step, number>;
  }

  /** Runs one step and counts its time, a step that fails too. */
  async time<T>(step: Step, run: () => Promise<T>): Promise<T> {
    const started = Date.parse(this.now());
    try {
      return await run();
    } finally {
      this.totals[step] += Date.parse(this.now()) - started;
    }
  }

  /** Each step's time so far. */
  read(): Readonly<Record<Step, number>> {
    return { ...this.totals };
  }

  /** The time of all steps so far. */
  sum(): number {
    return Object.values<number>(this.totals).reduce((sum, ms) => sum + ms, 0);
  }
}
