// A person's commit whose gate gave no answer runs, and no gate looked for the documents it makes
// suspect (ADR-0855, section 8). The resident check finds them from the revisions alone.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { observeDocumentFreshnessFindings } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { applyKnowledgeGitHooks, inspectKnowledgeGitHooks } from "../src/knowledge-git-hooks.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** The tools the hook itself needs; no `lervo` is among them. */
const PATH_WITHOUT_LERVO = "/usr/bin:/bin";

it("finds later the documents of a commit whose gate gave no answer, without a gate's record", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unanswered-commit-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { HOME: root, PATH: PATH_WITHOUT_LERVO },
    });
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  const suspects = async () => {
    const observed = await observeDocumentFreshnessFindings({
      repositoryRoot: root,
      now: new Date(),
    });
    return observed.findings.map((finding) => finding.documentPath);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_unanswered" }));
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nThe runtime is `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  // The resident's first look records only where it starts.
  expect(await suspects()).toEqual([]);

  await applyKnowledgeGitHooks(await inspectKnowledgeGitHooks(root));
  await write("src/runtime.ts", "export const alive = false;\n");
  git("commit", "-q", "-a", "-m", "change the runtime");
  // The hook ran and found no `lervo`, so nothing but its marker line is kept of this commit.
  expect(await readFile(resolve(root, ".git/lervo/failed-open"), "utf8")).toMatch(
    /^commit git_hook \S+ lervo_missing\n$/u,
  );
  expect(await suspects()).toEqual(["docs/specs/runtime.md"]);
});
