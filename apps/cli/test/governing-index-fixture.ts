// A stored relation web whose documents name the given paths, for tests of what reads its
// governing index and not of how a refresh makes it.
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  buildRelationWeb,
  RELATION_WEB_STATE_PATH,
  writeRelationWebStore,
  type GoverningIndex,
} from "@lervo/repository-knowledge";

const RECORD_ROOTS = ["docs/evidence"];

/** Document → the paths it names. One under a record root or a roadmap folder does not govern. */
export type GoverningNames = Readonly<Record<string, readonly string[]>>;

/** What each governing document of an index names. */
export const governingNames = (index: GoverningIndex): GoverningNames =>
  Object.fromEntries(
    index.documents.map((document, at) => [
      document,
      Object.keys(index.entries).filter((path) => index.entries[path]!.includes(at)),
    ]),
  );

export async function storeGoverningIndex(root: string, names: GoverningNames): Promise<void> {
  const recorded = (path: string) => RECORD_ROOTS.some((folder) => path.startsWith(`${folder}/`));
  const { web } = buildRelationWeb({
    documents: Object.entries(names).map(([path, named]) => ({
      path,
      content: `# Document\n\n${named.map((name) => `[named](/${name})`).join("\n")}\n`,
      role: recorded(path) ? "other_documents" : "canonical_documents",
    })),
    trackedFiles: Object.keys(names),
    packages: [],
    commands: [],
    lineage: [],
    archiveScopes: [],
    observedRevision: null,
  });
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  await mkdir(dirname(store), { recursive: true, mode: 0o700 });
  writeRelationWebStore(store, web, new Date().toISOString(), "keep", {
    files: new Map(),
    basis: null,
    links: new Map(),
    recordRoots: { roots: RECORD_ROOTS },
  });
}
