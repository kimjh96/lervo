// A file of the context server's counts, rewritten whole. The changes of one wait share one write,
// so a busy server does not rewrite the file at every hook (resident-context-socket.md#hook-times).
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

/**
 * How long the first unwritten change waits for others before one write carries them all. It bounds
 * a server's writes by the time it runs, not by its hooks, and what a forced kill loses.
 */
const WRITE_WAIT_MS = 10_000;

export interface GatheredFile {
  /** Something changed: the file is written with it within the wait. */
  changed(): void;
  /** Writes what still waits for a write, and resolves once the latest write landed. */
  flush(): Promise<void>;
  /**
   * Writes everything so far before the process exits at once, as after an overrun, which waits
   * for no `flush`. Its own temporary file keeps a write still in flight out of it.
   */
  writeBeforeExit(): void;
}

/**
 * The file `name` in `directory`, owner-only. A write goes through `<temporary>.tmp`, and the one
 * before an exit through `<temporary>.exit.tmp`. No write starts before `ready` settled.
 */
export function gatheredFile(options: {
  directory: string;
  name: string;
  temporary: string;
  contents: () => string;
  ready?: Promise<unknown>;
}): GatheredFile {
  const { directory, contents } = options;
  const path = resolve(directory, options.name);
  let writing: Promise<void> = Promise.resolve(options.ready).then(
    () => undefined,
    () => undefined,
  );
  let waiting: NodeJS.Timeout | undefined;
  const write = () => {
    clearTimeout(waiting);
    waiting = undefined;
    const bytes = contents();
    const temporary = resolve(directory, `${options.temporary}.tmp`);
    writing = writing
      .then(async () => {
        // Owner-only whatever mask a served hook applied meanwhile.
        await writeFile(temporary, bytes, { mode: 0o600 });
        await rename(temporary, path);
      })
      // Each write holds every count so far, so the next one carries what a failed write missed;
      // only a server whose last write failed leaves its file short.
      .catch(() => undefined);
  };
  return {
    changed() {
      waiting ??= setTimeout(write, WRITE_WAIT_MS).unref();
    },
    flush() {
      if (waiting !== undefined) write();
      return writing;
    },
    writeBeforeExit() {
      const temporary = resolve(directory, `${options.temporary}.exit.tmp`);
      try {
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        writeFileSync(temporary, contents(), { mode: 0o600 });
        renameSync(temporary, path);
      } catch {
        // Like a failed write above: the file keeps what the last write that landed held.
      }
    },
  };
}
