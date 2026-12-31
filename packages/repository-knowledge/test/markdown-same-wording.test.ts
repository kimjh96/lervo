import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { expect, it, onTestFinished } from "vitest";

import { compileConfiguredDocumentNormalizationCandidateObserved, sha256 } from "../src/index.js";
import { markdownWordsUnchanged } from "../src/markdown-same-wording.js";

it.each([
  ["wrapping", "# A\n\nOne two\nthree.\n", "# A\n\nOne\ntwo three.\n"],
  ["blank lines", "# A\n- one\n- two\n", "# A\n\n- one\n\n- two\n"],
  ["markers", "* *one*\n", "- _one_\n"],
  [
    "table padding",
    "| a | b |\n|---|:--|\n| 1 | 2 |\n",
    "| a   | b |\n| --- | :----- |\n| 1 | 2 |\n",
  ],
  [
    "paragraphs",
    "# A\n\nOne. Two [b](b.md). Three.\n",
    "# A\n\nOne.\n\nTwo [b](b.md).\n\nThree.\n",
  ],
  ["bullets", "One. `Two` ends.\n\nThree.\n", "- One.\n- `Two` ends.\n  - Three.\n"],
])("takes a text that differs only in %s for the same words", (_name, left, right) => {
  expect(markdownWordsUnchanged(left, right)).toBe(true);
});

it.each([
  ["a word", "One two.\n", "One three.\n"],
  ["a link's target", "[a](b.md)\n", "[a](c.md)\n"],
  ["a heading's level", "# A\n", "## A\n"],
  ["the spacing of code", "```\na  b\n```\n", "```\na b\n```\n"],
  ["an item's number", "1. a\n2. b\n", "- a\n- b\n"],
  ["the order of words", "- a\n- b\n", "- b\n- a\n"],
  ["emphasis", "a **b**\n", "a b\n"],
  ["a column's alignment", "| a |\n|:--|\n", "| a |\n|--:|\n"],
])("tells a text that differs in %s apart", (_name, left, right) => {
  expect(markdownWordsUnchanged(left, right)).toBe(false);
});

it("proposes no change for an answer that only spaces the document differently", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-same-reading-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await applyInitPlan(
    await createInitPlan({ root, projectId: "prj_same_reading", now: new Date(0) }),
  );
  await mkdir(join(root, "docs/operations"), { recursive: true });
  const sources = {
    "docs/operations/spaced.md": "# Spaced\n\nKeep this\nguide current.\n",
    "docs/operations/worded.md": "# Worded\n\nKeep this\nguide current.\n",
  };
  for (const [path, content] of Object.entries(sources)) await writeFile(join(root, path), content);
  const answers: Record<string, string> = {
    "docs/operations/spaced.md": "# Spaced\n\nKeep this guide current.\n",
    "docs/operations/worded.md": "# Worded\n\nKeep this guide up to date.\n",
  };
  const { candidate } = await compileConfiguredDocumentNormalizationCandidateObserved({
    repositoryRoot: root,
    signal: new AbortController().signal,
    ceilings: { maximumObservedTokens: 100, maximumElapsedMilliseconds: 10_000 },
    compiler: {
      descriptor: {
        compilerId: "lervo.fixture.same-reading",
        compilerVersion: "1",
        compilerBuildId: sha256("same-reading"),
        provider: "codex",
        isolation: "external_no_capabilities",
      },
      normalize: async () => {
        throw new Error("the observed compiler boundary was bypassed");
      },
      normalizeObserved: async (envelope) => ({
        response: {
          schemaVersion: 1,
          documents: envelope.documents.map(({ path, sourceUnits }) => ({
            sourcePath: path,
            outputs: [
              {
                path,
                content: answers[path]!,
                coveredUnitIndexes: sourceUnits.map(({ index }) => index),
              },
            ],
          })),
          telemetry: {
            filesystemReads: 0,
            filesystemWrites: 0,
            shellProcesses: 0,
            networkRequests: 0,
            externalActions: 0,
            toolCalls: 0,
            complete: true,
          },
        },
        tokenUsage: {
          status: "observed",
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
          totalTokens: 2,
        },
      }),
    },
  });
  const written = Object.fromEntries(
    candidate.items.map((item) => [item.sourcePath, item.outputs[0]!.contentHash]),
  );
  expect(written).toEqual({
    "docs/operations/spaced.md": sha256(sources["docs/operations/spaced.md"]),
    "docs/operations/worded.md": sha256(answers["docs/operations/worded.md"]!),
  });
});
