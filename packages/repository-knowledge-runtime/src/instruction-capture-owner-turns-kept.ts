// The owner's turns a resident process has already read, so a reader that asks again reads only the
// files that came since. A work look puts the words of every waiting call together, and each call
// read every kept file again: on 2026-12-27 one look with 101 calls spent 14.0 s there, and a
// turn's end waited 12.5 s behind it (pli_8dca1c5b).
import type { OwnerTurn } from "./instruction-capture-owner-turn.js";

/**
 * Each root's kept turns by file name. A file's name holds the time it was kept and the digest of
 * its words, and it is written whole, so the same name means the same words. A name the next
 * reading of the root does not list is dropped, so its words leave memory after their file.
 */
export class OwnerTurnsKept {
  readonly #byRoot = new Map<string, Map<string, Promise<OwnerTurn | null>>>();

  /**
   * The turn of each name, in their order; null for a file that did not read, which the next call
   * reads again, as it does one whose read failed. A read under way serves every caller.
   */
  async of(
    root: string,
    names: readonly string[],
    read: (name: string) => Promise<OwnerTurn | null>,
  ): Promise<ReadonlyArray<OwnerTurn | null>> {
    const kept = this.#byRoot.get(root) ?? new Map<string, Promise<OwnerTurn | null>>();
    this.#byRoot.set(root, kept);
    const listed = new Set(names);
    for (const name of kept.keys()) if (!listed.has(name)) kept.delete(name);
    const turns: Array<OwnerTurn | null> = [];
    for (const name of names) {
      const reading = kept.get(name) ?? read(name);
      kept.set(name, reading);
      const turn = await reading.catch((error: unknown) => {
        kept.delete(name);
        throw error;
      });
      if (turn === null) kept.delete(name);
      turns.push(turn);
    }
    return turns;
  }
}
