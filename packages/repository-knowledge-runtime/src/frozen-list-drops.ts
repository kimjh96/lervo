// The frozen-list lines a Lervo change must drop (migration.md "Prettier"). Under the store's
// authority, `.prettierignore`'s Lervo-managed block lists the paths Prettier skipped before the
// move, and it only shrinks: a change to a listed path deletes that path's line in the same change,
// or `format:check` and the store-mode lint fail. Every Lervo change to tracked bytes under the
// store is a proposal, so each proposal names the lines applying it drops.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { knowledgeFrozenListPaths } from "@lervo/repository-knowledge";

/** The paths among `paths` that the checkout's frozen list names, in the order given. */
export async function frozenListPathsAmong(
  repositoryRoot: string,
  paths: readonly string[],
): Promise<string[]> {
  const prettierignore = await readFile(resolve(repositoryRoot, ".prettierignore"), "utf8").catch(
    () => "",
  );
  const listed = new Set(knowledgeFrozenListPaths(prettierignore) ?? []);
  return paths.filter((path) => listed.has(path));
}
