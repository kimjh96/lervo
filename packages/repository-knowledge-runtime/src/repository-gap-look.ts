import { onWatchGap } from "@lervo/project-storage";

/**
 * Finds what a gap of the process's event stream hid from a repository's watch (ADR-1166): after
 * each gap it reads the repository and calls `changed` when the reading differs from the last one.
 * One reading runs at a time, and a gap that comes meanwhile gets one more after it. A reading
 * that fails counts as a change, so the caller reads the repository itself and reports why it
 * cannot. It opens no watch, so a look makes no gap of its own.
 *
 * It resolves once the first reading is known. A change made after that is found.
 */
export async function lookAtRepositoryAfterGaps(input: {
  read: () => Promise<string>;
  changed: () => void;
}): Promise<() => void> {
  const read = () => input.read().catch(() => null);
  let known: string | null = null;
  let stopped = false;
  let again = false;
  let reading = true;
  const settled = () => {
    reading = false;
    if (!again || stopped) return;
    again = false;
    void look();
  };
  const look = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    const now = await read();
    if (stopped) return;
    const moved = now === null || now !== known;
    known = now;
    if (moved) input.changed();
    settled();
  };
  // Heard before the first reading, so a gap that comes while it runs is looked at after it.
  const unsubscribe = onWatchGap(() => void look());
  known = await read();
  settled();
  return () => {
    stopped = true;
    unsubscribe();
  };
}
