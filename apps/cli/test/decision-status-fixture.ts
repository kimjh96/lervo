// A repository whose branch cites a proposed decision record, for the tests of ADR-0995.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { onTestFinished } from "vitest";

import { decisionStatusBeforeAction } from "../src/decision-status-checkout.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";

export const RECORD = "docs/decisions/0001-wait.md";
export const NOW = new Date("2026-12-26T06:00:00.000Z");
export const text = (status: string) =>
  `# ADR-0001: Wait\n\nStatus: ${status}\n\n## Decision\n\nA caller waits.\n`;

/** A branch whose one commit cites a record that `main` holds as proposed. */
export async function checkout() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const commit = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
    git("add", "-A");
    git("commit", "-q", "-m", "chore: step");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_decisionstatus" }));
  await commit(RECORD, text("`proposed`"));
  git("switch", "-q", "-c", "work");
  await commit("src/wait.ts", "// ADR-0001: waits.\nexport const wait = 1;\n");
  return { root, git, commit };
}

export const before = (root: string, command: string) =>
  decisionStatusBeforeAction({
    workingDirectory: root,
    calls: knowledgeReading("claude")!.toolCalls("Bash", { command }, root),
    now: NOW,
  });

/** The checks a push or a merge went on without, as the checkout keeps them. */
export const markersOf = (root: string) => resolve(root, ".git/lervo/decision-status-unfinished");
export const kept = (root: string) => readdir(markersOf(root)).catch(() => []);

/** Makes main share no commit with the branch, so Git cannot tell what the branch adds. */
export const partFromMain = (git: (...args: string[]) => string) =>
  git("branch", "-f", "main", git("commit-tree", "HEAD^{tree}", "-m", "chore: apart"));
