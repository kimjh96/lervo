// ADR-1212, ADR-1217: what a serving process holds open at a path from one use to the next. Closing
// a written file is an event for the file event service of macOS, so a process that writes one file
// many times a minute opens it once.
import { statSync } from "node:fs";

/** Something open on a file. */
export interface OpenFile {
  /** The file that was opened, by `fileAt`; another may stand at the path since. */
  readonly file: string;
}

/** Which file stands at a path; null for none. */
export const fileAt = (path: string): string | null => {
  const found = statSync(path, { bigint: true, throwIfNoEntry: false });
  return found === undefined ? null : `${found.dev}:${found.ino}`;
};

export interface OpenFileKeeper<Opened extends OpenFile> {
  /** What is open at a path, or what `start` opens; kept until it is given back. */
  hold(path: string, start: () => Opened): Opened;
  close(): void;
}

/**
 * Holds up to `maximum` files open. A use must be synchronous, so none is ever in use when it is
 * closed here. One whose file was replaced or removed is opened anew.
 */
export function keepOpenFiles<Opened extends OpenFile>(
  maximum: number,
  close: (opened: Opened) => void,
): OpenFileKeeper<Opened> {
  /** In the order of their last use, the longest ago first. */
  const held = new Map<string, Opened>();
  const drop = (path: string) => {
    const found = held.get(path);
    held.delete(path);
    if (found !== undefined) close(found);
  };
  return {
    hold: (path, start) => {
      const found = held.get(path);
      if (found !== undefined && found.file !== fileAt(path)) drop(path);
      const opened = held.get(path) ?? start();
      held.delete(path);
      held.set(path, opened);
      for (const oldest of held.keys()) {
        if (held.size <= maximum) break;
        drop(oldest);
      }
      return opened;
    },
    close: () => [...held.keys()].forEach(drop),
  };
}
