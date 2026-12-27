import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { defaultDecisionTaxonomy } from "@lervo/project";

import { defaultRepositoryKnowledgePolicy, repositoryRecordRoots } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const taxonomy = defaultDecisionTaxonomy;
const RESERVED = ["docs/archive", "docs/evidence", "docs/inherited", "docs/research"];

async function checkout(policy: string | null): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-record-roots-"));
  roots.push(root);
  await mkdir(join(root, ".lervo/knowledge"), { recursive: true });
  if (policy !== null) await writeFile(join(root, ".lervo/knowledge/policy.yaml"), policy);
  return root;
}

it("takes the default record roots and the reserved trees without a policy", async () => {
  const found = await repositoryRecordRoots(await checkout(null), taxonomy);
  expect(found).toEqual(expect.arrayContaining([...RESERVED, "docs/adr", "docs/decisions"]));
  expect(found).not.toContain("docs");
});

it("takes the record roots a repository declares in place of the defaults", async () => {
  const root = await checkout(
    JSON.stringify({
      ...defaultRepositoryKnowledgePolicy,
      documentFreshness: { recordRoots: ["dated/notes"] },
    }),
  );
  expect(await repositoryRecordRoots(root, taxonomy)).toEqual([...RESERVED, "dated/notes"]);
});

it("fails on a policy it cannot read, so no index is made as if nothing were declared", async () => {
  await expect(
    repositoryRecordRoots(await checkout("documentFreshness: [\n"), taxonomy),
  ).rejects.toThrow();
  // Only a missing file means nothing was declared; any other read failure is one.
  const unreadable = await checkout(null);
  await mkdir(join(unreadable, ".lervo/knowledge/policy.yaml"));
  await expect(repositoryRecordRoots(unreadable, taxonomy)).rejects.toThrow("EISDIR");
});
