import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { DocumentRouteStateFiles } from "../src/document-route-state-files.js";

/** The classifier's state files, kept plainly in a test repository. */
export function documentRouteStateFiles(root: string): DocumentRouteStateFiles {
  return {
    async read(path, _maximumBytes, knows) {
      const text = await readFile(resolve(root, path), "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        },
      );
      const value: unknown = text === null ? null : JSON.parse(text);
      return value !== null && knows(value) ? value : null;
    },
    async replace(path, _maximumBytes, value) {
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), JSON.stringify(value));
    },
  };
}
