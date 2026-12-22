// A launch-record file whose content does not read, kept beside the new one a write begins. Its
// bytes may name open conversations' worktrees, so they are moved and never overwritten.
import { createHash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { CommandFailure } from "./command-error-output.js";

/** Where a file at `recordsPath` with these bytes goes; the same bytes always go to one place. */
function setAsidePath(recordsPath: string, bytes: Buffer): string {
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  return resolve(dirname(recordsPath), `${basename(recordsPath, ".json")}.unread-${digest}.json`);
}

/**
 * The step that moves the file away, or a refusal when its bytes cannot be read at all: then the
 * disk or the host failed, not the content, and the file may be whole.
 */
export async function unreadFileSetAside(recordsPath: string): Promise<() => Promise<void>> {
  const bytes = await readFile(recordsPath).catch((error: unknown) => {
    throw new CommandFailure(
      "launch_records_unreadable",
      "Lervo could not read its records of prepared sessions, so it left them as they are.",
      { cause: (error as NodeJS.ErrnoException).code ?? "unknown" },
    );
  });
  return () => rename(recordsPath, setAsidePath(recordsPath, bytes));
}
