import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

const COVERED_HEAD = "refs/worktree/lervo/freshness-covered-head";

const gitIn =
  (root: string) =>
  (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

/** One checkout or view, with its resident's state and check. */
function place(root: string, view: boolean) {
  const git = gitIn(root);
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  const head = () => git("rev-parse", "HEAD");
  return {
    ...{ root, git, write, head },
    commit: (message: string) => {
      git("add", "-A");
      git("commit", "-q", "-m", message);
      return head();
    },
    check: () =>
      recordResidentDocumentFreshnessSuspicions({
        ...{ root, head: head(), now: new Date() },
        assembledCommit: view ? head() : null,
      }),
    store: () => readDocumentFreshnessUncheckedStore(root),
    suspects: async () =>
      (await readDocumentFreshnessSuspicionSets(root)).flatMap((set) =>
        set.documents.map((document) => document.documentPath),
      ),
    covered: () => git("for-each-ref", "--format=%(objectname)", COVERED_HEAD),
    dropped: (count: number | null, lastDroppedAt: string | null = new Date().toISOString()) =>
      write(
        `${STATE}/unchecked.json`,
        JSON.stringify({
          ...{ schemaVersion: 1, changes: [], coveredCount: 0, lastDroppedAt },
          ...{ droppedCount: 22, droppedResidentCount: count },
        }),
      ),
  };
}

type Place = ReturnType<typeof place>;

/**
 * A knowledge store view, or a checkout, whose resident began at the first commit: a document names
 * a source file, the file changed, and the resident then lost the range in which it did.
 */
async function lostRange(options: { view: boolean } = { view: true }) {
  const root = await mkdtemp(join(tmpdir(), "lervo-lost-range-"));
  roots.push(root);
  const checkout = place(join(root, "checkout"), false);
  await mkdir(checkout.root);
  checkout.git("init", "-q", "-b", "main");
  checkout.git("config", "user.name", "Someone");
  checkout.git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root: checkout.root, projectId: "prj_lostrange" }));
  await checkout.write("src/runtime.ts", "export const alive = true;\n");
  await checkout.write("docs/specs/runtime.md", "# Runtime\n\nSee `src/runtime.ts`.\n");
  const first = checkout.commit("start");
  const view = place(join(root, "view"), true);
  if (options.view) checkout.git("worktree", "add", "-q", "--detach", view.root, first);
  const repo = options.view ? view : checkout;
  expect(await repo.check()).toEqual({ status: "initialized" });
  await repo.write("src/runtime.ts", "export const alive = false;\n");
  const head = repo.commit("change the runtime");
  // The checkpoint moved past the change, so only what was lost says the document is suspect.
  await repo.write(
    `${STATE}/resident.json`,
    JSON.stringify({ schemaVersion: 1, checkedRevision: head }),
  );
  return { ...repo, first, changed: head, parent: root };
}

/** A view made before Lervo recorded the covered HEAD. */
async function olderView() {
  const view = await lostRange();
  view.git("update-ref", "-d", COVERED_HEAD);
  return view;
}

/** A view whose log of HEAD is gone, as Git expires it entry by entry. */
async function withoutLog(view: Awaited<ReturnType<typeof lostRange>>) {
  await rm(view.git("rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"));
  return view;
}

describe("ADR-0932 a lost range of the resident", () => {
  it.each([
    ["null", null, lostRange],
    ["2", 2, lostRange],
    ["null, in a view of an older version", null, olderView],
    ["null, after the log of HEAD expired", null, async () => withoutLog(await lostRange())],
  ])(
    "closes dropped ranges (%s) only by a check from the covered HEAD, though HEAD did not move",
    async (_, count, made) => {
      const view = await made();
      await view.dropped(count);
      expect(await view.check()).toMatchObject({ status: "checked" });
      const [set] = await readDocumentFreshnessSuspicionSets(view.root);
      expect(set).toMatchObject({ baseRevision: view.first, headRevision: view.changed });
      expect(await view.suspects()).toEqual(["docs/specs/runtime.md"]);
      // How many were dropped stays history; only what stayed unchecked is closed.
      expect(await view.store()).toMatchObject({ droppedCount: 22, droppedResidentCount: 0 });
      expect(view.covered()).toBe(view.changed);
      expect(await view.check()).toEqual({ status: "unchanged" });
    },
  );

  it("reads a store an older version wrote as unknown, and closes it the same way", async () => {
    const view = await lostRange();
    await view.write(`${STATE}/unchecked.json`, JSON.stringify({ changes: [], droppedCount: 22 }));
    expect((await view.store()).droppedResidentCount).toBeNull();
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.store()).toMatchObject({ droppedCount: 22, droppedResidentCount: 0 });
  });

  it("closes what a damaged store lost only by the check, and keeps its other counts unknown", async () => {
    const view = await lostRange();
    await view.write(`${STATE}/unchecked.json`, '{"changes":[');
    expect(await view.store()).toMatchObject({ unreadable: "content_invalid" });
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.suspects()).toEqual(["docs/specs/runtime.md"]);
    expect(await view.store()).toMatchObject({
      ...{ changes: [], unreadable: null, droppedResidentCount: 0 },
      ...{ droppedCount: null, coveredCount: null },
    });
  });

  it.each([
    ["whose start Git lost", { baseRevision: "a".repeat(40), failedStep: "history_rewritten" }],
    ["that names no start", { failedStep: "checkpoint_lost" }],
  ])("clears a kept range %s, and keeps a gate's miss", async (_, lost) => {
    const view = await lostRange();
    const occurredAt = new Date().toISOString();
    await recordDocumentFreshnessUncheckedChange(view.root, {
      ...{ enforcementPoint: "resident", changeDigest: "sha256:lost", occurredAt },
      ...{ reasonCode: "relation_web_stale", ...lost },
    });
    await recordDocumentFreshnessUncheckedChange(view.root, {
      ...{ enforcementPoint: "commit_gate", changeDigest: "sha256:gate", occurredAt },
      reasonCode: "deadline_exceeded",
    });
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.suspects()).toEqual(["docs/specs/runtime.md"]);
    expect((await view.store()).changes).toMatchObject([{ enforcementPoint: "commit_gate" }]);
  });

  it("keeps the count when the check from the covered HEAD fails, and closes it on the retry", async () => {
    const view = await lostRange();
    await view.dropped(null);
    const policyPath = resolve(view.root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await rm(policyPath);
    expect(await view.check()).toMatchObject({ status: "unchecked", failedStep: "policy" });
    expect(await view.store()).toMatchObject({
      changes: [{ baseRevision: view.first }],
      droppedResidentCount: null,
    });
    expect(view.covered()).toBe(view.first);
    await writeFile(policyPath, policy);
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.store()).toMatchObject({ changes: [], droppedResidentCount: 0 });
  });

  it("moves the covered HEAD only while no range is left unchecked", async () => {
    const view = await lostRange();
    await view.write("notes.txt", "one\n");
    const next = view.commit("a later change");
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(view.covered()).toBe(next);
    await rm(resolve(view.root, STATE, "resident.json"));
    view.git("update-ref", COVERED_HEAD, "HEAD~2");
    // The range that lost its checkpoint is checked from the older commit, not from this HEAD.
    await recordDocumentFreshnessUncheckedChange(view.root, {
      ...{ enforcementPoint: "resident", changeDigest: "sha256:lost" },
      ...{ reasonCode: "relation_web_stale", failedStep: "checkpoint_lost" },
      occurredAt: new Date().toISOString(),
    });
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.suspects()).toEqual(["docs/specs/runtime.md"]);
    expect(view.covered()).toBe(next);
  });
});

describe("ADR-0932 a lost range without a commit known to come before it", () => {
  it.each([
    [
      "lost its beginning",
      async ({ log }: { log: string }) =>
        writeFile(log, (await readFile(log, "utf8")).split("\n").slice(1).join("\n")),
    ],
    ["is missing", ({ log }: { log: string }) => rm(log)],
    [
      "names a first commit Git no longer holds",
      async ({ log, first }: { log: string; first: string }) =>
        writeFile(log, (await readFile(log, "utf8")).replaceAll(first, "b".repeat(40))),
    ],
  ])("leaves an older view's count unknown when the log of HEAD %s", async (_, damage) => {
    const view = await olderView();
    await view.dropped(null);
    const log = view.git("rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD");
    await damage({ log, first: view.first });
    expect(await view.check()).toEqual({ status: "unchanged" });
    await view.write("notes.txt", "unrelated\n");
    view.commit("a later change");
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.suspects()).toEqual([]);
    expect(await view.store()).toMatchObject({ droppedResidentCount: null });
    expect(view.covered()).toBe("");
  });

  it("leaves the count unknown after Git collected the covered HEAD, and goes on checking", async () => {
    const view = await lostRange();
    // A view's HEAD never descends from the one before, so only its log kept the older commit.
    const alone = view.git("commit-tree", `${view.changed}^{tree}`, "-m", "assembled");
    view.git("checkout", "-q", "--detach", alone);
    await view.write(
      `${STATE}/resident.json`,
      JSON.stringify({ schemaVersion: 1, checkedRevision: alone }),
    );
    const checkout = gitIn(join(view.parent, "checkout"));
    checkout("checkout", "-q", "--orphan", "other");
    checkout("commit", "-q", "-m", "other");
    checkout("branch", "-D", "main");
    checkout("reflog", "expire", "--expire=all", "--expire-unreachable=all", "--all");
    checkout("gc", "-q", "--prune=now");
    expect(() => view.git("cat-file", "-e", view.first)).toThrow();
    await view.dropped(null);
    expect(await view.check()).toEqual({ status: "unchanged" });
    await view.write("notes.txt", "unrelated\n");
    const next = view.commit("a later change");
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(await view.store()).toMatchObject({ droppedResidentCount: null });
    // With nothing left unchecked, the next check records the HEAD in use again.
    await rm(resolve(view.root, STATE, "unchecked.json"));
    await view.write("notes.txt", "more\n");
    view.commit("another change");
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect(view.covered()).toBe(view.head());
    expect(view.covered()).not.toBe(next);
  });

  it("records no covered HEAD while a range whose start is unknown is left", async () => {
    const view = await withoutLog(await olderView());
    await recordDocumentFreshnessUncheckedChange(view.root, {
      ...{ enforcementPoint: "resident", changeDigest: "sha256:lost" },
      ...{ reasonCode: "relation_web_stale", failedStep: "checkpoint_lost" },
      occurredAt: new Date().toISOString(),
    });
    await view.write("notes.txt", "unrelated\n");
    view.commit("a later change");
    expect(await view.check()).toMatchObject({ status: "checked" });
    expect((await view.store()).changes).toHaveLength(1);
    expect(view.covered()).toBe("");
  });

  it("leaves an older view's count unknown when its state is older than the log of HEAD", async () => {
    const view = await olderView();
    await view.dropped(null, new Date(Date.now() - HOUR).toISOString());
    expect(await view.check()).toEqual({ status: "unchanged" });
    expect(await view.store()).toMatchObject({ droppedResidentCount: null });
  });

  it.each([
    ["was damaged", (copy: Place) => copy.write(`${STATE}/unchecked.json`, '{"changes":[')],
    ["does not say when it dropped", (copy: Place) => copy.dropped(null, null)],
    ["dropped one more there", (copy: Place) => copy.dropped(4)],
  ])("never closes state copied into another checkout that %s", async (_, change) => {
    const checkout = await lostRange({ view: false });
    const copy = place(join(checkout.parent, "copy"), false);
    checkout.git("clone", "-q", checkout.root, copy.root);
    await cp(resolve(checkout.root, STATE), resolve(copy.root, STATE), { recursive: true });
    copy.git("config", "user.name", "Someone");
    copy.git("config", "user.email", "someone@example.com");
    await change(copy);
    const { droppedResidentCount } = await copy.store();
    expect(droppedResidentCount).not.toBe(0);
    expect(await copy.check()).toEqual({ status: "unchanged" });
    await copy.write("notes.txt", "unrelated\n");
    copy.commit("a later change");
    expect(await copy.check()).toMatchObject({ status: "checked" });
    expect(await copy.store()).toMatchObject({ droppedResidentCount });
    expect(copy.covered()).toBe("");
  });
});

describe("ADR-0932 what the resident recorded while the check ran", () => {
  const record = (occurredAt: string) => ({
    ...{ enforcementPoint: "resident" as const, changeDigest: "sha256:lost", occurredAt },
    ...{ reasonCode: "relation_web_stale" as const, failedStep: "checkpoint_lost" },
  });
  const clear = async (root: string, change: () => Promise<void>) => {
    const lost = await readDocumentFreshnessUncheckedStore(root);
    await change();
    await clearDocumentFreshnessResidentRanges(root, { starts: new Set(), lost });
    return readDocumentFreshnessUncheckedStore(root);
  };

  it("keeps counting a range dropped meanwhile, also when no time says so", async () => {
    const view = await lostRange();
    await view.dropped(2, null);
    expect(await clear(view.root, () => view.dropped(3, null))).toMatchObject({
      droppedResidentCount: 3,
    });
    await view.dropped(2, "2026-12-24T01:00:00.000Z");
    expect(await clear(view.root, () => view.dropped(2, "2026-12-24T02:00:00.000Z"))).toMatchObject(
      { droppedResidentCount: 2 },
    );
  });

  it("keeps a range recorded meanwhile, and removes the one it began from", async () => {
    const view = await lostRange();
    const later = { ...record("2026-12-24T02:00:00.000Z"), changeDigest: "sha256:later" };
    await recordDocumentFreshnessUncheckedChange(view.root, record("2026-12-24T01:00:00.000Z"));
    const store = await clear(view.root, () =>
      recordDocumentFreshnessUncheckedChange(view.root, later),
    );
    expect(store).toMatchObject({ changes: [later], coveredCount: 1 });
  });
});
