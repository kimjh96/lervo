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

/** After this many characters a provider keeps only an answer's start (ADR-0965). */
const SHOWN_WHOLE_CHARACTERS = 30_000;

async function ask(documents: Record<string, string>, flags: string[] = []) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-omitted-"));
  roots.push(root);
  await mkdir(resolve(root, "docs"));
  await writeFile(resolve(root, "README.md"), "# Fixture\nNothing here.\n");
  for (const [path, text] of Object.entries(documents)) await writeFile(resolve(root, path), text);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryomitted" }));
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
}

const DOCUMENTS: Record<string, string> = {
  [LONG_SECTION]: `# Zebrafish zebrafish\n\n${"zebrafish mandatory clause. ".repeat(1000)}\n`,
  [LARGE_FILE]: `# Zebrafish zebrafish\n\n${"zebrafish log entry.\n".repeat(Math.ceil(MAX_CONTEXT_SOURCE_BYTES / 20))}`,
  ...Object.fromEntries(
    Array.from({ length: 6 }, (_, index) => [
      `docs/small-${index}.md`,
      `# Note ${index}\n\nOne zebrafish note number ${index}.\n`,
    ]),
  ),
};

it("accounts for every recommended document: its exact text, or the reason it has none", async () => {
  const answer = JSON.parse(await ask(DOCUMENTS, ["--json"])) as {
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
  const output = await ask(DOCUMENTS);
  const beforeRules = output.slice(0, output.indexOf("Applied owner instructions:"));
  const passage = beforeRules.indexOf("| One zebrafish note number 0.");
  expect(passage).toBeGreaterThan(0);
  expect(beforeRules.indexOf("evidence_over_budget: ")).toBeGreaterThan(passage);
  expect(beforeRules).toMatch(/^evidence_over_budget: .*docs\/long-section\.md/mu);
  expect(beforeRules).toMatch(/^evidence_source_too_large: .*docs\/large-file\.md/mu);
});

it("stays below what a provider shows whole when every passage stands under long headings", async () => {
  const documents = Object.fromEntries(
    Array.from({ length: 20 }, (_, document) => [
      `docs/long-${document}.md`,
      `# Zebrafish ${"long heading words ".repeat(30)}${document}\n\n## Second zebrafish ${"more heading words ".repeat(30)}\n\n${Array.from({ length: 6 }, (_, item) => `- zebrafish item ${document} ${item}`).join("\n")}\n`,
    ]),
  );
  const output = await ask(documents);
  const beforeRules = output.slice(0, output.indexOf("Applied owner instructions:"));
  expect(beforeRules).toContain("| - zebrafish item");
  expect(beforeRules.length).toBeLessThan(SHOWN_WHOLE_CHARACTERS);
});
