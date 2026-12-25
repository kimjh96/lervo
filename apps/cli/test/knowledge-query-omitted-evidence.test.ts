import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { MAX_CONTEXT_SOURCE_BYTES } from "@lervo/context";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it } from "vitest";

import { runKnowledgeQuery } from "../src/knowledge-query-command.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const LONG_SECTION = "docs/long-section.md";
const LARGE_FILE = "docs/large-file.md";

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-omitted-"));
  roots.push(root);
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, "README.md"), "# Fixture\nNothing here.\n");
  await writeFile(
    resolve(root, LONG_SECTION),
    `# Zebrafish zebrafish\n\n${"zebrafish mandatory clause. ".repeat(700)}\n`,
  );
  await writeFile(
    resolve(root, LARGE_FILE),
    `# Zebrafish zebrafish\n\n${"zebrafish log entry.\n".repeat(Math.ceil(MAX_CONTEXT_SOURCE_BYTES / 20))}`,
  );
  for (let index = 0; index < 6; index++)
    await writeFile(
      resolve(root, `docs/small-${index}.md`),
      `# Note ${index}\n\nOne zebrafish note number ${index}.\n`,
    );
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryomitted" }));
  const query = async (...flags: string[]) => {
    let output = "";
    const code = await runKnowledgeQuery([...flags, "zebrafish"], {
      cwd: root,
      stdout: (message) => {
        output += message;
      },
      stderr: (message) => {
        throw new Error(message);
      },
    });
    expect(code).toBe(0);
    return output;
  };
  return { query };
}

it("accounts for every recommended document: its exact text, or the reason it has none", async () => {
  const { query } = await fixture();
  const answer = JSON.parse(await query("--json")) as {
    hits: { path: string }[];
    passages: { path: string }[];
    omittedPassages?: { path: string; reason: string }[];
  };
  const omitted = answer.omittedPassages ?? [];
  expect([...answer.passages, ...omitted].map(({ path }) => path).toSorted()).toEqual(
    answer.hits.map(({ path }) => path).toSorted(),
  );
  expect(omitted).toContainEqual({
    path: LONG_SECTION,
    reason: "evidence_over_budget",
    bytes: expect.any(Number),
    maximumBytes: expect.any(Number),
  });
  expect(omitted).toContainEqual({
    path: LARGE_FILE,
    reason: "evidence_source_too_large",
    bytes: expect.any(Number),
    maximumBytes: MAX_CONTEXT_SOURCE_BYTES,
  });
  // Every other document fits, however far down it ranks.
  expect(new Set(answer.passages.map(({ path }) => path)).size).toBe(6);
});

it("shows the documents' passages, then names those left without, before the owner rules", async () => {
  const { query } = await fixture();
  const output = await query();
  const beforeRules = output.slice(0, output.indexOf("Applied owner instructions:"));
  const passage = beforeRules.indexOf("| One zebrafish note number 0.");
  expect(passage).toBeGreaterThan(0);
  expect(beforeRules.indexOf("evidence_over_budget: ")).toBeGreaterThan(passage);
  expect(beforeRules).toMatch(/^evidence_over_budget: .*docs\/long-section\.md/mu);
  expect(beforeRules).toMatch(/^evidence_source_too_large: .*docs\/large-file\.md/mu);
});
