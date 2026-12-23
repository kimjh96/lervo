// The absolute path a shell word names, the same for every provider whose session runs POSIX shell
// commands.
import { isAbsolute, resolve } from "node:path";

/** `path` from `directory`, or null when the shell makes it other than it is written. */
export function shellPath(path: string, directory: string): string | null {
  if (path.includes("$") || path.includes("`") || path.startsWith("~")) return null;
  return isAbsolute(path) ? resolve(path) : resolve(directory, path);
}
