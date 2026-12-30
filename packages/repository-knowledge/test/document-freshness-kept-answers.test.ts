import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { readSettledFreshnessAnswers } from "../src/document-freshness-assessment-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A checkout whose file of answers holds `count` records that prove nothing. */
async function checkoutKeeping(count: number): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-kept-answers-"));
  roots.push(root);
  const path = resolve(
    resolveProjectPaths(root).knowledgeState,
    "document-freshness-assessments.json",
  );
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ schemaVersion: 1, records: Array(count).fill({}) }));
  return root;
}

it("reads as many answers as it writes, and says that it could not read more", async () => {
  expect(await readSettledFreshnessAnswers(await checkoutKeeping(4_096))).toEqual([]);
  expect(await readSettledFreshnessAnswers(await checkoutKeeping(4_097))).toBeNull();
});
