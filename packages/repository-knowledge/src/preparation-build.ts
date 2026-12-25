import { lstat, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { fileStamp } from "./file-stamp.js";
import { sha256 } from "./integrity.js";

/**
 * The code that prepares a knowledge query, as the stamps of the files beside this module
 * (ADR-0837). An installed CLI keeps its whole bundle there, so an upgrade or a rebuilt bundle
 * changes it. In a workspace build it changes only when this package is built again: rebuilding a
 * workspace dependency such as `@lervo/project` alone leaves it unchanged.
 */
export async function queryPreparationBuild(): Promise<string> {
  const directory = dirname(fileURLToPath(import.meta.url));
  const entries = await readdir(directory, { withFileTypes: true });
  const stamps = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(
        async (entry) =>
          `${entry.name}\0${fileStamp(await lstat(resolve(directory, entry.name), { bigint: true }))}`,
      ),
  );
  return sha256(stamps.sort().join("\n"));
}
