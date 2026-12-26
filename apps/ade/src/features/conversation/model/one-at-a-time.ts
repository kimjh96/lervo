/**
 * Runs one piece of work at a time. A call while it runs joins it and has it run once more after,
 * so two runs never race to show their result.
 */
export class OneAtATime {
  private under: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly work: () => Promise<void>,
    /** Whether the work is no longer wanted, so nothing runs again. */
    private readonly ended: () => boolean,
  ) {}

  get running(): boolean {
    return this.under !== null;
  }

  run(): Promise<void> {
    if (this.under !== null) this.again = true;
    else this.under = this.repeat();
    return this.under;
  }

  private async repeat(): Promise<void> {
    try {
      do {
        this.again = false;
        await this.work();
      } while (this.again && !this.ended());
    } finally {
      this.under = null;
    }
  }
}
