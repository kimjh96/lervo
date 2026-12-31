import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { generatedKnowledgeDigest } from "../src/generated-knowledge-stamps.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SHARD = `${lervoRelativePaths.knowledgeStructuralConcepts}/0a`;

async function checkout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-generated-stamps-"));
  roots.push(root);
  return root;
}

it("answers the same until the generated knowledge changes, also where there is none", async () => {
  const root = await checkout();
  const none = await generatedKnowledgeDigest(root);
  expect(await generatedKnowledgeDigest(root)).toBe(none);
  await mkdir(resolve(root, SHARD), { recursive: true });
  const empty = await generatedKnowledgeDigest(root);
  expect(empty).not.toBe(none);
  await writeFile(resolve(root, SHARD, "one.yaml"), "one: 1\n");
  const one = await generatedKnowledgeDigest(root);
  expect(one).not.toBe(empty);
  expect(await generatedKnowledgeDigest(root)).toBe(one);
});

it("differs after a bundle was written in place, which no folder's stamp shows", async () => {
  const root = await checkout();
  const bundle = resolve(root, lervoRelativePaths.knowledgeStructuralBundles, "45/one.yaml");
  await mkdir(dirname(bundle), { recursive: true });
  await writeFile(bundle, "one: 1\n");
  const before = await generatedKnowledgeDigest(root);
  await writeFile(bundle, "one: 1\ntwo: 2\n");
  expect(await generatedKnowledgeDigest(root)).not.toBe(before);
});

it("lists no concept shard, so the concepts it holds cost nothing", async () => {
  const root = await checkout();
  await mkdir(resolve(root, SHARD), { recursive: true });
  await chmod(resolve(root, SHARD), 0o000);
  try {
    await expect(generatedKnowledgeDigest(root)).resolves.toMatch(/^sha256:/u);
    await chmod(resolve(root, SHARD, ".."), 0o000);
    await expect(generatedKnowledgeDigest(root)).rejects.toMatchObject({ code: "EACCES" });
  } finally {
    await chmod(resolve(root, SHARD, ".."), 0o700);
    await chmod(resolve(root, SHARD), 0o700);
  }
});
