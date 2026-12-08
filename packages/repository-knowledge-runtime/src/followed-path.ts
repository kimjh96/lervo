// Where a path really is, for the `path` denials of ADR-0743: the pre-tool hook's refusal and the
// after-the-fact audit of denied effects (ADR-0761) compare both ends as written and as followed.
import { realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/**
 * Where `path` really is: its longest part that exists, before any glob segment, with its symbolic
 * links followed, and the rest as written. A part Lervo cannot look at stays as written.
 */
export function followedPath(path: string): string {
  const glob = path.search(/[*?[]/u);
  let existing = glob === -1 ? path : dirname(path.slice(0, glob + 1));
  for (;;) {
    try {
      return join(realpathSync.native(existing), relative(existing, path));
    } catch {
      const parent = dirname(existing);
      if (parent === existing) return path;
      existing = parent;
    }
  }
}
