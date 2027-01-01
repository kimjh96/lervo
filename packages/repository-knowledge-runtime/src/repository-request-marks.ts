import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { REPOSITORY_REQUEST_NAMES } from "./repository-change-classification.js";

/**
 * Which request files stand in a repository's state directory, and which writing of each. A request
 * replaces its file, so its number and the time it changed tell two requests with the same bytes
 * apart. A file that cannot be read for another reason than being absent throws.
 */
export async function repositoryRequestMarks(state: string): Promise<string> {
  const marks = REPOSITORY_REQUEST_NAMES.map(async (name) => {
    try {
      const { ino, ctimeNs } = await lstat(resolve(state, name), { bigint: true });
      return `${ino}:${ctimeNs}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
      throw error;
    }
  });
  return (await Promise.all(marks)).join(" ");
}
