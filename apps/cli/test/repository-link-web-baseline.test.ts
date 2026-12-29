import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  archiveScopes,
  buildDocumentLinkWeb,
  buildRelationWeb,
  documentLinksOf,
  missingAmendmentBacklinks,
  relationWebReadsDocument,
  relationWebTaxonomy,
  repositoryScanPriority,
  repositoryTrackedFiles,
} from "@lervo/repository-knowledge";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const BASELINE = "apps/cli/test/repository-link-web-baseline.json";

/**
 * ADR-0852 section 7: the repository's own link web may not gain an accepted amendment its target
 * does not name back (ADR-0880), or a canonical document that nothing links to. The baseline lists each entry
 * on `main` when the check landed. An entry not in it fails, so a repair elsewhere cannot make room
 * for a new gap; an entry repaired fails until the same change removes it, so the list only
 * shrinks. `docs:check` runs this test, so a change of documentation alone is checked too.
 */
interface LinkWebBaseline {
  schemaVersion: 1;
  missingBacklinks: string[];
  orphans: string[];
}

const difference = (left: readonly string[], right: readonly string[]) => {
  const known = new Set(right);
  return left.filter((entry) => !known.has(entry));
};

describe("the repository's link web", () => {
  it("adds no amendment without its back link and no canonical document linked from nowhere", async () => {
    const baseline = JSON.parse(
      await readFile(resolve(repositoryRoot, BASELINE), "utf8"),
    ) as LinkWebBaseline;
    const files = await repositoryTrackedFiles(repositoryRoot);
    const taxonomy = await relationWebTaxonomy(repositoryRoot);
    const documents = await Promise.all(
      files.filter(relationWebReadsDocument).map(async (path) => ({
        path,
        content: await readFile(resolve(repositoryRoot, path), "utf8"),
        role: repositoryScanPriority(path, taxonomy),
      })),
    );
    const relation = buildRelationWeb({
      documents,
      trackedFiles: files,
      packages: [],
      commands: [],
      lineage: [],
      archiveScopes: archiveScopes(taxonomy),
      observedRevision: null,
    });
    const { directoryFileCounts, documents: found, trackedFiles } = relation.web;
    const web = buildDocumentLinkWeb({
      documents: new Map(
        documents.map((document) => {
          const { role, historical } = found.get(document.path)!;
          return [document.path, { role, historical, links: documentLinksOf(document) }];
        }),
      ),
      exists: (path) => trackedFiles.has(path) || directoryFileCounts.has(path),
    });
    const missing = missingAmendmentBacklinks(relation.web).map(
      (entry) => `${entry.path} -> ${entry.target}`,
    );
    const added = difference(missing, baseline.missingBacklinks);
    expect(added, `Add the back link to each target:\n${added.join("\n")}`).toEqual([]);
    const orphaned = difference(web.orphans, baseline.orphans);
    expect(
      orphaned,
      `Link each canonical document from the document that should lead to it:\n${orphaned.join("\n")}`,
    ).toEqual([]);
    const repaired = [
      ...difference(baseline.missingBacklinks, missing),
      ...difference(baseline.orphans, web.orphans),
    ];
    expect(
      repaired,
      `Remove each repaired entry from ${BASELINE}:\n${repaired.join("\n")}`,
    ).toEqual([]);
  }, 60_000);
});
