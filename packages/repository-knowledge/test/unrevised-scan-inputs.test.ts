import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { unrevisedScanInputsDigest } from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const LEFT_OUT = { paths: [".vercel"], ignored: [] };

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unrevised-inputs-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unrevised_inputs" }));
  await mkdir(resolve(root, ".vercel/one"), { recursive: true });
  for (const name of ["a.md", "b.md", "one/c.md"])
    await writeFile(resolve(root, ".vercel", name), "# Notes\n");
  return root;
}

it("tells a folder it cannot list by the failure of the look", async () => {
  const root = await repository();
  const folder = resolve(root, ".vercel/one");
  await chmod(folder, 0o000);
  try {
    await expect(unrevisedScanInputsDigest(root, LEFT_OUT)).rejects.toMatchObject({
      code: "EACCES",
      path: resolve(folder, ".git"),
    });
  } finally {
    await chmod(folder, 0o700);
  }
  await expect(unrevisedScanInputsDigest(root, LEFT_OUT)).resolves.toMatch(/^sha256:/u);
});

it("tells more files than the policy allows from a policy it cannot read", async () => {
  const root = await repository();
  const path = resolve(root, ".lervo/knowledge/policy.yaml");
  const policy = await readFile(path, "utf8");
  await writeFile(path, policy.replace(/maxFiles: \d+/u, "maxFiles: 2"));
  await expect(unrevisedScanInputsDigest(root, LEFT_OUT)).rejects.toMatchObject({
    code: "knowledge_source_limit_exceeded",
  });
  await writeFile(path, "limits: [");
  const unread = await unrevisedScanInputsDigest(root, LEFT_OUT).catch((error: unknown) => error);
  expect(unread).toBeInstanceOf(Error);
  expect(unread).not.toMatchObject({ code: "knowledge_source_limit_exceeded" });
});
