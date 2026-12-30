import { lstat } from "node:fs/promises";

import { resolveProjectPaths } from "@lervo/project";
import {
  inspectRepositoryCoordinationHome,
  type RepositoryCoordinationHome,
} from "@lervo/project-storage";

/**
 * The repository's coordination home for a read that writes nothing, or null where there is none:
 * no Lervo project is at the root, or it has not coordinated yet. A home that cannot be found or
 * read throws with its code, so its records never read as none.
 */
export async function readableCoordinationHome(
  repositoryRoot: string,
): Promise<RepositoryCoordinationHome | null> {
  const project = await lstat(resolveProjectPaths(repositoryRoot).projectManifest).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  return project === null ? null : inspectRepositoryCoordinationHome(repositoryRoot);
}
