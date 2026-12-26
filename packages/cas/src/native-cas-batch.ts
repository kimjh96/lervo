import type { NativeCas, NativeCasOperation, NativeCasResult } from "./native-cas.js";

type Pending = {
  operation: NativeCasOperation;
  resolve: (result: NativeCasResult | undefined) => void;
  reject: (error: unknown) => void;
};
const syscalls = new Set(["mkdir", "lstat", "link", "open", "fstat", "read", "close"]);

function validResult(value: NativeCasResult | undefined, operation: NativeCasOperation): boolean {
  if (!value || typeof value.created !== "boolean" || (operation.length === 1 && value.created))
    return false;
  switch (value.status) {
    case "complete":
      return Buffer.isBuffer(value.bytes) && value.bytes.byteLength <= 65536;
    case "large":
      return true;
    case "failed":
      return (
        ["system_error", "unsafe_path"].includes(value.code) &&
        Number.isInteger(value.errno) &&
        value.errno >= (value.code === "system_error" ? 1 : 0) &&
        value.errno <= 2147483647 &&
        syscalls.has(value.syscall) &&
        Number.isInteger(value.pathIndex) &&
        value.pathIndex >= 0 &&
        value.pathIndex < operation.length
      );
    default:
      return false;
  }
}

/** The most operations one native group accepts: `LERVO_CAS_GROUP_LIMIT` in `native/cas-io.h`. */
const GROUP_OPERATIONS = 16;
/** Groups at work at once: one per default thread of the pool. It bounds native result memory. */
const GROUPS_IN_FLIGHT = 4;

/**
 * Operations past one group wait for the next, so a large read stays one job per group.
 * A result of undefined selects ordinary I/O only when native work was not admitted.
 */
export function createNativeCasBatch(native: NativeCas) {
  const queued: Pending[] = [];
  let groupsInFlight = 0;
  let scheduled = false;
  const run = (group: Pending[]) => {
    const fail = (error: unknown) => {
      for (const item of group) item.reject(error);
    };
    let work: Promise<NativeCasResult[]>;
    try {
      work = native.batch(group.map((item) => item.operation));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === "native_cas_capacity")
        for (const item of group) item.resolve(undefined);
      else fail(error);
      return;
    }
    groupsInFlight++;
    void Promise.resolve(work)
      .then((results) => {
        if (
          !Array.isArray(results) ||
          results.length !== group.length ||
          !group.every((item, index) => validResult(results[index], item.operation))
        ) {
          throw Object.assign(new Error("Invalid native CAS results."), {
            code: "native_cas_invalid_result",
          });
        }
        for (const [index, item] of group.entries()) item.resolve(results[index]!);
      })
      .catch(fail)
      .finally(() => {
        groupsInFlight--;
        dispatch();
      });
  };
  const dispatch = () => {
    while (queued.length > 0 && groupsInFlight < GROUPS_IN_FLIGHT)
      run(queued.splice(0, GROUP_OPERATIONS));
  };
  return (operation: NativeCasOperation): Promise<NativeCasResult | undefined> => {
    if (
      operation.some(
        (path) => !path.startsWith("/") || path.includes("\0") || Buffer.byteLength(path) >= 4096,
      )
    )
      return Promise.resolve(undefined);
    const snapshot: NativeCasOperation =
      operation.length === 1 ? [operation[0]] : [operation[0], operation[1], operation[2]];
    return new Promise((resolve, reject) => {
      queued.push({ operation: snapshot, resolve, reject });
      if (scheduled) return;
      scheduled = true;
      setImmediate(() => {
        scheduled = false;
        dispatch();
      });
    });
  };
}
