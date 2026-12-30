// What a reader of other conversations' records may take for "holds nothing" (Lervo ADE
// coordination, "Reading them"): a record that is gone, or one it read and cannot use. A record it
// could not read, as when the process or the Mac has no file handle left, says nothing of what it
// holds, so its reader fails and the claim is refused (rule_71ba2fb394f82b0827829cd2).
import { fail } from "./workforce-state-validation.js";

/** The code of the system call that failed behind `error`, or null when none did. */
function systemFailure(error: unknown): string | null {
  for (let at = error; at instanceof Error; at = at.cause) {
    const { code, errno } = at as NodeJS.ErrnoException;
    if (typeof errno === "number" && typeof code === "string") return code;
  }
  return null;
}

/** The record `read` gives, null when it is gone or cannot be used; throws when it was not read. */
export async function usableRecord<T>(read: () => Promise<T | null>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    const failure = systemFailure(error);
    if (failure === null || failure === "ENOENT") return null;
    return fail("workforce_state_invalid", "A coordination record could not be read.", error);
  }
}

/**
 * Reads every record at once, and each that failed once more on its own: together they may want
 * more file handles than are left, and one alone wants one. The second failure is thrown.
 */
export async function readTogetherThenAlone<T>(
  recordIds: readonly string[],
  read: (recordId: string) => Promise<T>,
): Promise<T[]> {
  const together = await Promise.allSettled(recordIds.map(async (recordId) => read(recordId)));
  const records: T[] = [];
  for (const [index, result] of together.entries())
    records.push(result.status === "fulfilled" ? result.value : await read(recordIds[index]!));
  return records;
}
