// Structural concepts nearing the concept registry's bound (review of #1099): named in the
// attention report past 75% while they are still written and read.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
  KNOWLEDGE_CONCEPT_WARNING_BYTES,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import {
  readStructuralConceptsNearBound,
  structuralConceptAttentionItems,
} from "../src/structural-concept-attention.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const quiet = (root: string) => ({ cwd: root, stdout: () => undefined, stderr: () => undefined });
const large = "concept_af1498caa261a7030abb2e56";
const small = "concept_0c71420e0ffe2383da9afa62";

async function concept(root: string, conceptId: string, bytes: number, path: string) {
  const file = resolve(
    root,
    ".lervo/state/knowledge/current/structural/concepts",
    conceptId.slice("concept_".length, "concept_".length + 2),
    `${conceptId}.yaml`,
  );
  await mkdir(dirname(file), { recursive: true });
  const head = `assurance: unreviewed\nconceptId: ${conceptId}\npath: ${path}\nsourceUnitVersionIds:\n`;
  const unit = "  - uv_0c71420e0ffe2383da9afa62\n";
  await writeFile(file, head + unit.repeat(Math.ceil((bytes - head.length) / unit.length)));
}

describe("naming a structural concept near the registry's bound (review of #1099)", () => {
  it("names a concept past 75% of the bound, and none below it", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-attention-"));
    roots.push(root);
    await concept(root, large, KNOWLEDGE_CONCEPT_WARNING_BYTES + 4096, "docs/knowledge/index.md");
    await concept(root, small, 4096, "docs/guide.md");
    const items = structuralConceptAttentionItems(await readStructuralConceptsNearBound(root));
    expect(items).toMatchObject([
      {
        kind: "structural_concept_near_bound",
        itemId: `structural_concept_near_bound_${large}`,
        conceptId: large,
        documentPath: "docs/knowledge/index.md",
        boundBytes: KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
        requiresUserAction: false,
        blocking: false,
      },
    ]);
    expect(items[0]!.bytes).toBeGreaterThan(KNOWLEDGE_CONCEPT_WARNING_BYTES);
    expect(items[0]!.instruction).toContain("It is still written and read");
  });

  it("shows the concept in lervo application attention", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-attention-cli-"));
    roots.push(root);
    expect(await runCli(["init"], quiet(root))).toBe(0);
    await concept(root, large, KNOWLEDGE_CONCEPT_WARNING_BYTES + 4096, "docs/knowledge/index.md");
    const output: string[] = [];
    expect(
      await runCli(["application", "attention", "--json"], {
        ...quiet(root),
        stdout: (message) => output.push(message),
      }),
    ).toBe(0);
    expect(JSON.parse(output.join("")).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "structural_concept_near_bound",
          conceptId: large,
          documentPath: "docs/knowledge/index.md",
          attribution: expect.objectContaining({ actor: "knowledge compiler" }),
        }),
      ]),
    );
  });
});
