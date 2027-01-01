// ADR-1220: adds lines to a file that a serving process keeps open, for a log that grows many times
// a minute. Each text is one write at the file's end, so what several processes add stands whole.
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, closeSync, constants, fstatSync, openSync } from "node:fs";

import { keepOpenFiles, type OpenFile, type OpenFileKeeper } from "./kept-open-files.js";

interface AppendFile extends OpenFile {
  readonly descriptor: number;
}

/** The files a serving process holds open to add to. */
export type AppendFileKeeper = OpenFileKeeper<AppendFile>;

const OWNER_ONLY = 0o600;
/** Files held at once: one for each of four projects. */
const MAXIMUM_HELD = 4;

export const keepAppendFiles = (): AppendFileKeeper =>
  keepOpenFiles<AppendFile>(MAXIMUM_HELD, ({ descriptor }) => closeSync(descriptor));

const keeperOfRun = new AsyncLocalStorage<AppendFileKeeper>();

/** Runs a hook, and all it starts, with the files `keeper` holds open between hooks. */
export function withKeptAppendFiles<T>(keeper: AppendFileKeeper, run: () => T): T {
  return keeperOfRun.run(keeper, run);
}

/** Opens the file, or makes it owner-only; a link there is refused. */
function open(path: string): AppendFile {
  const { O_APPEND, O_CREAT, O_NOFOLLOW, O_WRONLY } = constants;
  const descriptor = openSync(path, O_WRONLY | O_APPEND | O_CREAT | O_NOFOLLOW, OWNER_ONLY);
  const { dev, ino } = fstatSync(descriptor, { bigint: true });
  return { descriptor, file: `${dev}:${ino}` };
}

/** Adds `text` at the file's end; a process that keeps no file opens and closes it. */
export function appendToFile(path: string, text: string): void {
  const keeper = keeperOfRun.getStore();
  const start = () => open(path);
  const { descriptor } = keeper?.hold(path, start) ?? start();
  try {
    appendFileSync(descriptor, text);
  } finally {
    if (keeper === undefined) closeSync(descriptor);
  }
}
