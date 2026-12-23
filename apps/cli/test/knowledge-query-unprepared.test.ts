import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { ContextQualityError } from "@lervo/context";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, expect, it, vi } from "vitest";

import { knowledgeQueryHeadline, readKnowledgeQueryOutput } from "../src/knowledge-query-output.js";
import { runKnowledgeQuery } from "../src/knowledge-query-command.js";

// The retrieval port fails the way it does on a busy host: its preparation deadline passes.
vi.mock("@lervo/repository-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-context")>()),
  withRetrievalPreparationBudget: () =>
    Promise.reject(new ContextQualityError("context_budget_exceeded")),
}));

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function query(root: string, args: string[]) {
  let output = "";
  let errors = "";
  const code = await runKnowledgeQuery(args, {
    cwd: root,
    stdout: (text) => {
      output += text;
    },
    stderr: (text) => {
      errors += text;
    },
  });
  return { code, output, errors };
}

it("names the unprepared recommendations and still prints the applied owner instructions", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-unprepared-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryunprepared" }));

  const text = await query(root, ["CI"]);
  expect(text.code).toBe(3);
  expect(text.errors).toBe("");
  const lines = text.output.split("\n");
  expect(lines[0]).toBe(
    "Lervo could not prepare repository knowledge recommendations (context_budget_exceeded): Retrieval did not fit its preparation time or host capacity, as happens on a busy host. Run the query again for the recommendations. The applied owner instructions below do not depend on them.",
  );
  expect(lines.some((line) => line.startsWith("Applied owner instructions: "))).toBe(true);
  expect(text.output).not.toContain(knowledgeQueryHeadline(0));
  expect(text.output).not.toContain("Context quality:");
  // No artifact verification was requested, so the query claims no verification outcome at all.
  expect(text.output).not.toContain("Artifact verification:");
  // The coverage notes still describe the checkout the recommendations would have come from.
  expect(lines).toContain(
    "Repository knowledge is not built in this checkout, so a query searches only its documents, without generated pages or reviewed claims. Run `lervo migrate knowledge`; Git ignores the generated output.",
  );
  // The ADE reads no count from it, so the missing recommendations never show as zero.
  expect(readKnowledgeQueryOutput(text.output)).toBeUndefined();

  const json = await query(root, ["--json", "CI"]);
  expect(json.code).toBe(3);
  const value = JSON.parse(json.output);
  expect(value).toMatchObject({
    retrieval: { status: "unavailable", reasonCode: "context_budget_exceeded" },
    quality: null,
    passages: null,
    recording: null,
    verification: null,
  });
  expect(value).not.toHaveProperty("hits");
  expect(value.instructions.report.status).toEqual(expect.any(String));
});

it("names artifact verification as not run instead of passed or failed", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-query-unprepared-verify-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_queryunpreparedverify" }));

  const result = await query(root, [
    "--verify-artifact",
    "README.md",
    "--expected-plan",
    `sha256:${"0".repeat(64)}`,
    "CI",
  ]);
  expect(result.code).toBe(3);
  expect(result.output).toContain(
    "Artifact verification: not run; the recommendations it is verified against were not prepared.",
  );
});
