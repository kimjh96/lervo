/** The cycles in progress in one resident process when it is read. */
export interface ResidentActivityReading {
  /** Cycles at work: the change fence, the admitted full cycle, and the refresh after it. */
  running: number;
  /** Cycles asking for the host's one full-cycle admission; they start no Git process. */
  waiting: number;
}

/**
 * Counts the cycles of every resident that shares it, so a log line can say what ran beside a
 * failure. It is an observation: no resident waits on it or decides by it.
 */
export interface ResidentActivity {
  /** Runs one cycle and counts it until it settles. */
  cycle<T>(run: () => Promise<T>): Promise<T>;
  /** Runs the admission request of a counted cycle, which counts as waiting until it settles. */
  admission<T>(request: () => Promise<T>): Promise<T>;
  read(): ResidentActivityReading;
}

export function residentActivity(): ResidentActivity {
  let cycles = 0;
  let waiting = 0;
  return {
    cycle: async (run) => {
      cycles += 1;
      try {
        return await run();
      } finally {
        cycles -= 1;
      }
    },
    admission: async (request) => {
      waiting += 1;
      try {
        return await request();
      } finally {
        waiting -= 1;
      }
    },
    read: () => ({ running: cycles - waiting, waiting }),
  };
}
