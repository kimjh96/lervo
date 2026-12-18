// What one look of the work room cost (pli_0f27aa00). A look reads every repository's records on
// every record change, and nothing said how long that took: pli_f3a66916 could only infer 17-23
// seconds per queued step. Each look now says its time and what it read.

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
  ended(repositories = 0, held = 0, given = 0): WorkLook {
    return { tookMs: this.since(), settleMs: this.settleMs, repositories, held, given };
  }

  private since(): number {
    return Date.parse(this.now()) - this.started;
  }
}

/** The resident log's line for one look: counts and times only, never a path or a record. */
export function workLookLine({ tookMs, settleMs, repositories, held, given }: WorkLook): string {
  return [
    `work_look took_ms=${tookMs}`,
    `settle_ms=${settleMs ?? "failed"}`,
    `repositories=${repositories}`,
    `held=${held}`,
    `given=${given}`,
  ].join(" ");
}
