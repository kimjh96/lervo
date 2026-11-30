/**
 * Loads a list one load at a time, however often a load is asked for: asks that arrive while one
 * runs are followed by exactly one more load. A burst of changes therefore costs two loads, never
 * one per change, and an older answer never replaces a newer one. A load that fails is not tried
 * again here; the session host says when the core answers again, and that is the next ask.
 * Returns the function that asks for a load.
 */
export function coalescedReload(load: () => Promise<unknown>): () => void {
  let running = false;
  let asked = false;
  const run = () => {
    running = true;
    asked = false;
    const settled = () => {
      running = false;
      if (asked) run();
    };
    void load().then(settled, settled);
  };
  return () => {
    if (running) asked = true;
    else run();
  };
}
