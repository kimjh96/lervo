import { closeSync, constants, fstatSync, openSync, type Stats } from "node:fs";

/** The writing ends of the subscribers' FIFOs that one writer pings after a commit (ADR-0602). */
export interface PingWriters {
  /** The writing end of the FIFO that `seen` shows at `path`; it throws as `openSync` does. */
  take(path: string, seen: Stats): number;
  /** Lets go of the FIFO at `path`, as when a write showed that nobody reads it. */
  drop(path: string): void;
  /** Lets go of every FIFO that is not among `paths`, whose subscribers are gone. */
  keepOnly(paths: ReadonlySet<string>): void;
  close(): void;
}

const openWriter = (path: string) =>
  openSync(path, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);

/**
 * Keeps each writing end open between commits. macOS reports a written FIFO to its file event
 * service when it is closed, so a writer that opens and closes it for each ping makes one report a
 * commit and subscriber (ADR-1207). The byte itself reaches the subscriber at once either way.
 *
 * A FIFO that was replaced has another inode, and is opened again.
 */
export function pingWriters(): PingWriters {
  const open = new Map<string, { descriptor: number; device: number; inode: number }>();
  const drop = (path: string) => {
    const held = open.get(path);
    if (held === undefined) return;
    open.delete(path);
    closeSync(held.descriptor);
  };
  return {
    take(path, seen) {
      const held = open.get(path);
      if (held !== undefined && held.device === seen.dev && held.inode === seen.ino)
        return held.descriptor;
      drop(path);
      const descriptor = openWriter(path);
      const { dev, ino } = fstatSync(descriptor);
      open.set(path, { descriptor, device: dev, inode: ino });
      return descriptor;
    },
    drop,
    keepOnly(paths) {
      for (const path of [...open.keys()]) if (!paths.has(path)) drop(path);
    },
    close() {
      for (const path of [...open.keys()]) drop(path);
    },
  };
}
