import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { recentlyChangedDocuments } from "../src/recently-changed-documents.js";

const NOW = new Date("2026-12-31T00:00:00.000Z");

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "lervo-recent-documents-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (date: string, email: string, ...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=T", "-c", `user.email=${email}`, ...args], {
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      stdio: "ignore",
    });
  git("", "t@example.test", "init", "--quiet", "-b", "main");
  await mkdir(join(root, "docs"));
  let revision = 0;
  const commit = async (date: string, email: string, ...paths: string[]) => {
    revision += 1;
    for (const path of paths) await writeFile(join(root, path), `${revision}\n`);
    git(date, email, "add", ".");
    git(date, email, "commit", "--quiet", "-m", `r${revision}`);
  };
  return { root, commit };
}

it("counts the last week's commits per document, without Lervo's own", async () => {
  const { root, commit } = await repository();
  await commit("2026-12-01T00:00:00Z", "a@example.test", "docs/old.md", "docs/a.md");
  await commit("2026-12-26T00:00:00Z", "a@example.test", "docs/a.md", "docs/한글.md", "code.ts");
  await commit("2026-12-27T00:00:00Z", "knowledge@lervo.invalid", "docs/old.md", "docs/a.md");
  await commit("2026-12-28T00:00:00Z", "b@example.test", "docs/a.md");
  expect(Object.fromEntries((await recentlyChangedDocuments(root, NOW))!)).toEqual({
    "docs/a.md": 2,
    "docs/한글.md": 1,
  });
});

it("answers unknown, not nothing, where Git cannot answer", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-no-git-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  expect(await recentlyChangedDocuments(root, NOW)).toBeNull();
});
