import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  conceptRegistryFileHash,
  KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
} from "../src/concept-registry-read.js";
import { sha256 } from "../src/integrity.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-registry-"));
  roots.push(root);
  return root;
}

describe("reading the concept registry (lervo upgrade's knowledge stage)", () => {
  it("hashes a concept past 256 KiB, as an index of every page grows to", async () => {
    // The concept of docs/knowledge/index.md was 272,440 bytes on 2026-12-04.
    const root = await directory();
    const bytes = `sourceUnitVersionIds:\n${"  - uv_0c71420e0ffe2383da9afa62\n".repeat(9_000)}`;
    expect(Buffer.byteLength(bytes)).toBeGreaterThan(256 * 1024);
    await writeFile(resolve(root, "concept.yaml"), bytes);
    expect(await conceptRegistryFileHash(resolve(root, "concept.yaml"))).toBe(sha256(bytes));
  });

  it("refuses a concept past the registry's bound, and a link, as a reconciliation conflict", async () => {
    const root = await directory();
    await writeFile(resolve(root, "large.yaml"), "x".repeat(KNOWLEDGE_CONCEPT_MAXIMUM_BYTES + 1));
    await expect(conceptRegistryFileHash(resolve(root, "large.yaml"))).rejects.toMatchObject({
      code: "knowledge_reconciliation_conflict",
    });
    await writeFile(resolve(root, "target.yaml"), "conceptId: concept_x\n");
    await symlink(resolve(root, "target.yaml"), resolve(root, "link.yaml"));
    await expect(conceptRegistryFileHash(resolve(root, "link.yaml"))).rejects.toMatchObject({
      code: "knowledge_reconciliation_conflict",
    });
  });
});
