// How long a tool hook spends reading and choosing agent memory (ADR-0726, "Agent memory
// performance"): the time is kept until the hook records its next delivery, which carries it, so a
// report sums a hook's deliveries to get its whole selection time. A hook that records no delivery
// leaves none. The clocks are the process's, so only a hook that chooses alone is timed.
import type { KnowledgeMemorySelectionTime } from "@lervo/repository-knowledge-runtime";

export interface MemorySelectionMeter {
  /**
   * Runs one step of the memory selection and adds its wall and CPU time to the meter, until a
   * returned promise settles.
   */
  measure<T>(work: () => T): T;
  /**
   * The time measured since the last take, then zero; undefined when nothing was measured since,
   * so a delivery recorded before the hook read memory claims no selection time.
   */
  take(): KnowledgeMemorySelectionTime | undefined;
}

/**
 * A meter for one hook. Wall time includes Git child processes the reads wait on. CPU time is this
 * process's user and system time over the same span on all its threads, the V8 compiler and garbage
 * collector threads and the file-read pool included, so it can exceed wall time; it leaves Git child
 * processes out.
 */
export function memorySelectionMeter(): MemorySelectionMeter {
  let wall = 0n;
  let cpu = 0;
  let timed = false;
  const add = (startWall: bigint, startCpu: NodeJS.CpuUsage) => {
    const used = process.cpuUsage(startCpu);
    wall += process.hrtime.bigint() - startWall;
    cpu += used.user + used.system;
    timed = true;
  };
  function measure<T>(work: () => T): T {
    const startWall = process.hrtime.bigint();
    const startCpu = process.cpuUsage();
    let result: T;
    try {
      result = work();
    } catch (error) {
      add(startWall, startCpu);
      throw error;
    }
    if (result instanceof Promise) return result.finally(() => add(startWall, startCpu)) as T;
    add(startWall, startCpu);
    return result;
  }
  return {
    measure,
    take() {
      if (!timed) return undefined;
      const time = { wallMicroseconds: Number(wall / 1000n), cpuMicroseconds: Math.round(cpu) };
      wall = 0n;
      cpu = 0;
      timed = false;
      return time;
    },
  };
}

/** Runs `work` under the meter, or plainly for a hook that times no memory selection. */
export function measured<T>(meter: MemorySelectionMeter | undefined, work: () => T): T {
  return meter === undefined ? work() : meter.measure(work);
}
