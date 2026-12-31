// The watch of a real repository under a kernel that says nothing, as macOS does around the
// opening and closing of another watch (ADR-1166).
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { watchDirectory } from "@lervo/project-storage";
import { expect, it, onTestFinished, vi } from "vitest";

import { REPOSITORY_REQUEST_NAMES } from "../src/repository-change-classification.js";
import { watchRepositoryChanges } from "../src/repository-change-watch.js";
import { convergenceRepositoryDigest } from "../src/source-fingerprint.js";

const kernel = vi.hoisted(() => ({
  opened: [] as string[],
  watchers: [] as { emit(event: string, error: Error): boolean }[],
}));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  watch: (directory: string) => {
    kernel.opened.push(directory);
    const watcher = Object.assign(new EventEmitter(), {
      close(this: EventEmitter) {
        this.emit("close");
      },
    });
    kernel.watchers.push(watcher);
    return watcher;
  },
}));

/** Longer than the later look after a gap and the reading that follows it. */
const BOTH_LOOKS_MS = 3_000;
const looked = () => new Promise((resolve) => setTimeout(resolve, BOTH_LOOKS_MS));

/** A repository with one commit, and a directory whose watch makes the gaps. */
function scene() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lervo-repository-gap-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  git("init", "-q");
  writeFileSync(join(root, "a.md"), "0");
  git("add", ".");
  git("commit", "-qm", "first");
  const other = join(root, "..");
  return { root, git, other, gap: () => watchDirectory(other, {}, () => undefined).close() };
}

it("finds each edit and commit another watch swallowed, and makes no gap itself", async () => {
  const { root, git, other, gap } = scene();
  const notify = vi.fn();
  const digest = vi.fn(convergenceRepositoryDigest);
  const stop = await watchRepositoryChanges(root, notify, notify, { digest });
  onTestFinished(stop);

  await looked();
  expect(notify).not.toHaveBeenCalled();
  const changes = [
    () => writeFileSync(join(root, "a.md"), "1"),
    // Dirty already, so Git's own answer does not move.
    () => writeFileSync(join(root, "a.md"), "2"),
    () => {
      mkdirSync(join(root, "new/deep"), { recursive: true });
      writeFileSync(join(root, "new/deep/b.md"), "0");
    },
    () => {
      git("add", ".");
      git("commit", "-qm", "second");
    },
  ];
  for (const change of changes) {
    notify.mockClear();
    change();
    gap();
    await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { timeout: 10_000 });
    await looked();
  }

  // The opening and the closing hid nothing: two looks each at most, and no look opens a watch.
  notify.mockClear();
  digest.mockClear();
  kernel.opened.length = 0;
  gap();
  await looked();
  await looked();
  expect(digest.mock.calls.length).toBeLessThanOrEqual(4);
  expect(kernel.opened).toEqual([other]);
  expect(notify).not.toHaveBeenCalled();
}, 60_000);

it("finds a request file another watch swallowed, though the repository's digest stays", async () => {
  const { root, gap } = scene();
  const state = join(root, ".lervo/state");
  mkdirSync(state, { recursive: true });
  // Replaced as the callers do it, with the same bytes each time.
  const ask = (name: string) => {
    writeFileSync(join(state, "asking.tmp"), "{}");
    renameSync(join(state, "asking.tmp"), join(state, name));
  };
  const notify = vi.fn();
  const digest = vi.fn(() => Promise.resolve("the same"));
  const stop = await watchRepositoryChanges(root, notify, notify, { digest });
  onTestFinished(stop);
  await looked();

  expect(REPOSITORY_REQUEST_NAMES).toHaveLength(2);
  for (const name of [...REPOSITORY_REQUEST_NAMES, ...REPOSITORY_REQUEST_NAMES]) {
    notify.mockClear();
    ask(name);
    gap();
    await looked();
    expect(notify, name).toHaveBeenCalled();
  }
  notify.mockClear();
  gap();
  await looked();
  expect(notify).not.toHaveBeenCalled();
}, 60_000);

it("watches a directory that arrived in a gap, and looks no more once stopped", async () => {
  const { root, gap } = scene();
  const notify = vi.fn();
  const digest = vi.fn(convergenceRepositoryDigest);
  const stop = await watchRepositoryChanges(root, notify, notify, {
    digest,
    watchMode: "directories",
  });
  // The reads that follow the watch's own start end first; none of them finds the directory.
  await looked();
  mkdirSync(join(root, "new"));
  writeFileSync(join(root, "new/b.md"), "0");
  gap();
  await vi.waitFor(() => expect(kernel.opened).toContain(join(root, "new")), { timeout: 10_000 });

  stop();
  await looked();
  digest.mockClear();
  gap();
  await looked();
  expect(digest).not.toHaveBeenCalled();
}, 60_000);

it("looks no more when a watch failed before the first reading was known", async () => {
  const { root, gap } = scene();
  kernel.watchers.length = 0;
  const failed = vi.fn();
  const digest = vi.fn(() => {
    if (digest.mock.calls.length === 1) kernel.watchers[0]!.emit("error", new Error("lost"));
    return Promise.resolve("read");
  });
  await watchRepositoryChanges(root, vi.fn(), failed, { digest });
  expect(failed).toHaveBeenCalledTimes(1);
  await looked();
  digest.mockClear();
  gap();
  await looked();
  expect(digest).not.toHaveBeenCalled();
}, 60_000);
