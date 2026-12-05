import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { refreshRelationWeb } from "../../../packages/repository-knowledge/src/relation-web-refresh.js";

import {
  freshnessOpenAtDeclaration,
  freshnessTurnChange,
} from "../src/terminal-freshness-turn-end.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-end-cli-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_turnendcli" }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  expect((await refreshRelationWeb(root, { commands: [], now: new Date() })).status).toBe(
    "current",
  );
  return { root, git, write };
}

describe("ADR-0716 turn change at Stop", () => {
  it("lists the commits the turn made and every path it wrote, but nothing a merge brought", async () => {
    const repo = await repository();
    const start = repo.git("rev-parse", "HEAD");
    repo.git("checkout", "-q", "-b", "other");
    await repo.write("other/elsewhere.txt", "other work\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "other work");
    repo.git("checkout", "-q", "main");
    // The turn starts here; a second's gap keeps the reflog's whole-second times apart.
    await new Promise((done) => setTimeout(done, 1100));
    const turnStartedAt = new Date();
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    const code = repo.git("rev-parse", "HEAD");
    repo.git("merge", "-q", "--no-ff", "-m", "merge other work", "other");
    await repo.write("notes.txt", "not yet committed\n");
    const change = await freshnessTurnChange(repo.root, turnStartedAt);
    expect(change).toMatchObject({
      baseRevision: start,
      authoredPaths: ["notes.txt", "src/runtime.ts"],
    });
    expect(change?.createdCommits).toContain(code);
    expect(change?.authoredPaths).not.toContain("other/elsewhere.txt");
  });

  it("names the living documents the turn leaves suspect for the declaration, writing nothing", async () => {
    const repo = await repository();
    await new Promise((done) => setTimeout(done, 1100));
    const turnStartedAt = new Date();
    await repo.write("src/runtime.ts", "export const alive = false;\n");
    repo.git("add", "-A");
    repo.git("commit", "-q", "-m", "change the runtime");
    expect(
      await freshnessOpenAtDeclaration({
        workingDirectory: repo.root,
        turnStartedAt,
        now: new Date(),
      }),
    ).toEqual({ documents: ["docs/specs/runtime.md"], unchecked: null });
  });
});
