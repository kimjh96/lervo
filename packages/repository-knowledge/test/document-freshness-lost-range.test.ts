import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { recordResidentDocumentFreshnessSuspicions } from "../src/document-freshness-resident-check.js";
import { readDocumentFreshnessSuspicionSets } from "../src/document-freshness-suspicion-store.js";
import {
  clearDocumentFreshnessResidentRanges,
  readDocumentFreshnessUncheckedStore,
  recordDocumentFreshnessUncheckedChange,
} from "../src/document-freshness-unchecked-store.js";

const STATE = ".lervo/state/knowledge/freshness-suspicions";
const HOUR = 60 * 60 * 1000;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * A repository whose resident starts at the second commit's change: a document names a source file,
 * the file changed, and the resident then lost the range in which it did.
 */
async function lostRange() {
  const root = await mkdtemp(join(tmpdir(), "lervo-lost-range-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const check = () =>
    recordResidentDocumentFreshnessSuspicions({
      root,
      head: git("rev-parse", "HEAD"),
      now: new Date(),
    });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lostrange" }));
  await write("src/runtime.ts", "export const alive = true;\n");
  await write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  const first = commit("start");
  await write("src/runtime.ts", "export const alive = false;\n");
  const head = commit("change the runtime");
  // The resident starts after the change, so nothing it kept says the document is suspect.
  expect(await check()).toEqual({ status: "initialized" });
  const store = () => readDocumentFreshnessUncheckedStore(root);
  const suspects = async () =>
    (await readDocumentFreshnessSuspicionSets(root)).flatMap((set) =>
      set.documents.map((document) => document.documentPath),
    );
  const dropped = (count: number | null, lastDroppedAt: string | null = new Date().toISOString()) =>
    write(
      `${STATE}/unchecked.json`,
      JSON.stringify({
        ...{ schemaVersion: 1, changes: [], coveredCount: 0, lastDroppedAt },
        ...{ droppedCount: 22, droppedResidentCount: count },
      }),
    );
  return { root, git, write, commit, check, store, suspects, dropped, first, head };
}

describe("ADR-0932 a lost range of the resident", () => {
  it.each([null, 2])(
    "closes dropped ranges (%s) only by a check from the first HEAD, though HEAD did not move",
    async (count) => {
      const repo = await lostRange();
      await repo.dropped(count);
      expect(await repo.check()).toMatchObject({ status: "checked" });
      const [set] = await readDocumentFreshnessSuspicionSets(repo.root);
      expect(set).toMatchObject({ baseRevision: repo.first, headRevision: repo.head });
      expect(await repo.suspects()).toEqual(["docs/specs/runtime.md"]);
      // How many were dropped stays history; only what stayed unchecked is closed.
      expect(await repo.store()).toMatchObject({ droppedCount: 22, droppedResidentCount: 0 });
      expect(await repo.check()).toEqual({ status: "unchanged" });
    },
  );

  it("reads a store an older version wrote as unknown, and closes it the same way", async () => {
    const repo = await lostRange();
    await repo.write(`${STATE}/unchecked.json`, JSON.stringify({ changes: [], droppedCount: 22 }));
    expect((await repo.store()).droppedResidentCount).toBeNull();
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await repo.store()).toMatchObject({ droppedCount: 22, droppedResidentCount: 0 });
  });

  it("closes what a damaged store lost only by the check, and keeps its other counts unknown", async () => {
    const repo = await lostRange();
    await repo.write(`${STATE}/unchecked.json`, '{"changes":[');
    expect(await repo.store()).toMatchObject({ unreadable: "content_invalid" });
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await repo.suspects()).toEqual(["docs/specs/runtime.md"]);
    expect(await repo.store()).toMatchObject({
      ...{ changes: [], unreadable: null, droppedResidentCount: 0 },
      ...{ droppedCount: null, coveredCount: null },
    });
  });

  it.each([
    ["whose start Git lost", { baseRevision: "a".repeat(40), failedStep: "history_rewritten" }],
    ["that names no start", { failedStep: "checkpoint_lost" }],
  ])("clears a kept range %s, and keeps a gate's miss", async (_, lost) => {
    const repo = await lostRange();
    const occurredAt = new Date().toISOString();
    await recordDocumentFreshnessUncheckedChange(repo.root, {
      ...{ enforcementPoint: "resident", changeDigest: "sha256:lost", occurredAt },
      ...{ reasonCode: "relation_web_stale", ...lost },
    });
    await recordDocumentFreshnessUncheckedChange(repo.root, {
      ...{ enforcementPoint: "commit_gate", changeDigest: "sha256:gate", occurredAt },
      reasonCode: "deadline_exceeded",
    });
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await repo.suspects()).toEqual(["docs/specs/runtime.md"]);
    expect((await repo.store()).changes).toMatchObject([{ enforcementPoint: "commit_gate" }]);
  });

  it("keeps the count when the check from the first HEAD fails, and closes it on the retry", async () => {
    const repo = await lostRange();
    await repo.dropped(null);
    const policyPath = resolve(repo.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    expect(await repo.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    expect(await repo.store()).toMatchObject({
      changes: [{ baseRevision: repo.first }],
      droppedResidentCount: null,
    });
    await writeFile(policyPath, policy);
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await repo.store()).toMatchObject({ changes: [], droppedResidentCount: 0 });
  });

  it.each([
    [
      "lost its beginning",
      async ({ root }: { root: string }) => {
        const path = resolve(root, ".git/logs/HEAD");
        await writeFile(path, (await readFile(path, "utf8")).split("\n").slice(1).join("\n"));
      },
    ],
    ["is missing", ({ root }: { root: string }) => rm(resolve(root, ".git/logs/HEAD"))],
    [
      "names a first commit Git no longer holds",
      async ({ root, first }: { root: string; first: string }) => {
        const path = resolve(root, ".git/logs/HEAD");
        const log = await readFile(path, "utf8");
        await writeFile(path, log.replaceAll(first, "b".repeat(40)));
      },
    ],
  ])("leaves the count unknown when the log of HEAD %s", async (_, damage) => {
    const repo = await lostRange();
    await repo.dropped(null);
    await damage(repo);
    expect(await repo.check()).toEqual({ status: "unchanged" });
    await repo.write("notes.txt", "unrelated\n");
    repo.commit("a later change");
    expect(await repo.check()).toMatchObject({ status: "checked" });
    expect(await repo.suspects()).toEqual([]);
    expect(await repo.store()).toMatchObject({ droppedResidentCount: null });
  });

  it("leaves the count unknown when the resident's state is older than the log of HEAD", async () => {
    const repo = await lostRange();
    await repo.dropped(null, new Date(Date.now() - HOUR).toISOString());
    expect(await repo.check()).toEqual({ status: "unchanged" });
    expect(await repo.store()).toMatchObject({ droppedResidentCount: null });
  });

  it("reads the log of a linked worktree's own HEAD", async () => {
    const repo = await lostRange();
    const view = join(repo.root, "view");
    repo.git("worktree", "add", "-q", "--detach", view, repo.head);
    const head = repo.head;
    await mkdir(resolve(view, STATE), { recursive: true });
    await writeFile(
      resolve(view, STATE, "unchecked.json"),
      JSON.stringify({ changes: [], droppedCount: 1, lastDroppedAt: new Date().toISOString() }),
    );
    expect(
      await recordResidentDocumentFreshnessSuspicions({ root: view, head, now: new Date() }),
    ).toEqual({ status: "checked", suspicionSetIds: [] });
    // The worktree began at this HEAD, so the older change was never in a range of its resident.
    expect(await readDocumentFreshnessSuspicionSets(view)).toEqual([]);
  });

  it("keeps counting a range dropped while the check ran", async () => {
    const repo = await lostRange();
    await repo.dropped(2, "2026-12-24T02:00:00.000Z");
    const known = { lastDroppedAt: "2026-12-24T01:00:00.000Z" };
    await clearDocumentFreshnessResidentRanges(repo.root, { starts: new Set(), lost: known });
    expect(await repo.store()).toMatchObject({ droppedResidentCount: 2 });
  });
});
