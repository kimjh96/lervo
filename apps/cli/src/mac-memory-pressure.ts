// How short of memory this Mac is, as its kernel says it: the level behind Activity Monitor's memory
// pressure. It is one number the kernel keeps, so a read costs one short program and no walk over
// the processes.
import { execFile } from "node:child_process";

/** `unknown`: the kernel gave no answer Lervo understands; never taken for `normal`. */
export type MemoryPressure = "normal" | "warning" | "critical" | "unknown";

const SYSCTL = "/usr/sbin/sysctl";
const LEVEL_NAME = "kern.memorystatus_vm_pressure_level";
/** The kernel's own numbers (`DISPATCH_MEMORYPRESSURE_*` in the macOS SDK). */
const LEVELS: ReadonlyMap<string, MemoryPressure> = new Map([
  ["1", "normal"],
  ["2", "warning"],
  ["4", "critical"],
]);
/** A turn's end may wait behind this read, so it is not given longer on a Mac that hardly answers. */
const READ_DEADLINE_MS = 2_000;

/** Runs a program and answers what it printed; rejects when it fails or takes too long. */
export type ReadProgram = (
  file: string,
  arguments_: readonly string[],
  deadlineMs: number,
) => Promise<string>;

const runProgram: ReadProgram = (file, arguments_, deadlineMs) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, [...arguments_], { encoding: "utf8" }, (error, stdout) => {
      clearTimeout(deadline);
      if (error === null) resolve(stdout);
      else reject(error);
    });
    // Answers at the deadline itself: a program on a Mac short of memory may take long to end too.
    const deadline = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Object.assign(new Error(`${file} did not answer.`), { code: "read_timed_out" }));
    }, deadlineMs);
  });

/**
 * A reader of the level. A read that fails answers `unknown`, and `unread` gets its error once until
 * a read succeeds again, so a Mac that never answers does not fill the log.
 */
export function macMemoryPressure(
  unread: (error: unknown) => void,
  run: ReadProgram = runProgram,
): () => Promise<MemoryPressure> {
  let failing = false;
  return async () => {
    try {
      const printed = (await run(SYSCTL, ["-n", LEVEL_NAME], READ_DEADLINE_MS)).trim();
      const level = LEVELS.get(printed);
      if (level === undefined)
        throw Object.assign(new Error("The kernel's memory pressure level is not a known one."), {
          code: "memory_pressure_level_unknown",
        });
      failing = false;
      return level;
    } catch (error) {
      if (!failing) unread(error);
      failing = true;
      return "unknown";
    }
  };
}
