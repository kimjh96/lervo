import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { RepositoryKnowledgeQueryIndex } from "@lervo/repository-knowledge";
import { SEARCH_MAX_SOURCE_CHARACTERS } from "@lervo/search";
import { afterEach, expect, it } from "vitest";

import { productDefaultRepositoryKnowledgeRanker } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** One such document used to refuse the whole corpus, and with it every query (ADR-0902). */
it("searches long, empty, and control-character documents with the product ranker", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unusual-documents-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unusualdocs" }));
  await mkdir(resolve(root, "docs"), { recursive: true });
  const filler = "ordinary words about nothing\n";
  const documents = {
    "docs/long.md": `# Long\n\n${filler.repeat(Math.ceil(SEARCH_MAX_SOURCE_CHARACTERS / filler.length))}\n## Late\n\nquokka habitat\n`,
    "docs/empty.md": "",
    "docs/control.md": "# Log\n\nterminal\u0007wombat\u001b output\n",
    "docs/plain.md": "# Plain\n\nnumbat burrow\n",
  };
  for (const [path, text] of Object.entries(documents)) await writeFile(resolve(root, path), text);

  for (const preparationCache of ["disabled", "reuse", "reuse"] as const) {
    const index = await RepositoryKnowledgeQueryIndex.prepare({
      repositoryRoot: root,
      preparationCache,
      ranker: productDefaultRepositoryKnowledgeRanker,
    });
    const first = (query: string) => index.query({ query }).hits[0]?.path;
    expect(first("quokka")).toBe("docs/long.md");
    expect(first("wombat")).toBe("docs/control.md");
    expect(first("numbat")).toBe("docs/plain.md");
    expect(index.query({ query: "quokka" }).unsearchedDocuments).toEqual([]);
  }
});
