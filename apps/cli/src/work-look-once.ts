// What one look of the work room reads once, however many of its calls ask for it. A call held back
// stays due, so what is read again for each call makes a look cost what waits, not what changed
// (rule_e340d7b8).

/** What was read by its key, each key once. */
export class ReadOnce<Key, Value> {
  private readonly reads = new Map<Key, Promise<Value>>();

  constructor(private readonly read: (key: Key) => Promise<Value>) {}

  /**
   * The value as first read. A read that failed is not kept: the call that asked fails, and the
   * next one reads again.
   */
  of(key: Key): Promise<Value> {
    const known = this.reads.get(key);
    if (known !== undefined) return known;
    const reading = this.read(key);
    this.reads.set(key, reading);
    reading.catch(() => {
      if (this.reads.get(key) === reading) this.reads.delete(key);
    });
    return reading;
  }
}
