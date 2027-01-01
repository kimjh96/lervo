import { requestKnowledgeResidentCycle } from "../src/knowledge-resident-request.js";
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";

const { watched, attempted, opened, closed, failOnce } = vi.hoisted(() => ({
  watched: new Set<string>(),
  attempted: [] as string[],
  opened: [] as { directory: string; recursive: boolean }[],
  closed: [] as string[],
  failOnce: new Set<string>(),
}));

// Recording which directories are watched proves the ignore boundary directly. Counting
// notifications cannot: one edit raises a variable number of native events, so an unchanged
// count only ever means the next one has not arrived yet.
vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();
  const record = (directory: string, options: unknown, listener: unknown) => {
    const open = actual.watch as (
      path: string,
      options: unknown,
      listener: unknown,
    ) => ReturnType<typeof actual.watch>;
    attempted.push(directory);
    if (failOnce.delete(directory))
      throw Object.assign(new Error("Directory is missing."), { code: "ENOENT" });
    const watcher = open(directory, options, listener);
    watched.add(directory);
    opened.push({ directory, recursive: (options as { recursive?: boolean }).recursive === true });
    const close = watcher.close.bind(watcher);
    watcher.close = () => {
      watched.delete(directory);
      closed.push(directory);
      close();
    };
    return watcher;
  };
  return { ...actual, default: actual, watch: record as unknown as typeof actual.watch };
});

// Counts how often the watch reads its scope, and lets a test act after the directories are listed
// but before the watch covers them: no native timing reaches that moment reliably.
const { scopeReads } = vi.hoisted(() => ({
  scopeReads: { count: 0, afterListing: undefined as (() => Promise<void>) | undefined },
}));
vi.mock("../src/repository-change-git.js", async (importActual) => {
  const actual = await importActual<typeof import("../src/repository-change-git.js")>();
  return {
    ...actual,
    repositoryChangeGit: (root: string) => {
      const git = actual.repositoryChangeGit(root);
      return {
        ...git,
        read: async (args: string[]) => {
          // The references are read last, once both directory lists are complete.
          if (args[0] === "for-each-ref") {
            scopeReads.count += 1;
            const act = scopeReads.afterListing;
            scopeReads.afterListing = undefined;
            await act?.();
          }
          return git.read(args);
        },
      };
    },
  };
});

const { watchRepositoryChanges } = await import("../src/repository-change-watch.js");
const { defaultRepositoryChangeWatchMode } = await import("../src/repository-change-platform.js");
const execute = promisify(execFile);

const watchedUnder = (directory: string) =>
  [...watched].filter((path) => path === directory || path.startsWith(`${directory}${sep}`));

it("observes nested source edits and replica requests without watching ignored file contents", async () => {
  const root = await mkdtemp(join(tmpdir(), "lervo-watch-"));
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await mkdir(join(root, "source/nested"), { recursive: true });
    await mkdir(join(root, "cache"));
    await mkdir(join(root, ".lervo/state"), { recursive: true });
    await writeFile(join(root, ".gitignore"), "cache/\n.lervo/state/\n");
    await writeFile(join(root, "source/nested/file.ts"), "first");
    await writeFile(join(root, "cache/file"), "first");
    const notify = vi.fn();
    stop = await watchRepositoryChanges(root, notify, notify, { watchMode: "directories" });
    // Native watch registration can settle asynchronously; first observe a source hint.
    await vi.waitFor(
      async () => {
        await writeFile(join(root, "source/nested/file.ts"), "subscribed");
        expect(notify).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
    // A rename naming a watched directory itself makes the watcher close and re-register it, so
    // being watched is transient and must be waited for. Never being watched is invariant: an
    // ignored directory is never put in the set at all, so sampling it at any instant is sound.
    await vi.waitFor(() => expect(watched.has(join(root, "source/nested"))).toBe(true), {
      timeout: 10_000,
    });
    expect(watchedUnder(join(root, "cache"))).toEqual([]);
    notify.mockClear();
    // A rename can close this directory's own watcher moments before the write, losing that one
    // notification for good, so repeat the stimulus inside the wait instead of writing once.
    await vi.waitFor(
      async () => {
        await writeFile(join(root, "source/nested/file.ts"), "second");
        expect(notify).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
    // An ignored edit re-runs the tracked-path scan, which must not widen the watched set.
    await writeFile(join(root, "cache/file"), "second");
    notify.mockClear();
    await vi.waitFor(
      async () => {
        await writeFile(join(root, ".lervo/state/request.next"), "hint");
        await rename(
          join(root, ".lervo/state/request.next"),
          join(root, ".lervo/state/repository-replica-request.json"),
        );
        expect(notify).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
    // ADR-0606: a foreground command's request that the resident look at its inputs.
    notify.mockClear();
    await vi.waitFor(
      async () => {
        await requestKnowledgeResidentCycle(root);
        expect(notify).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
    // Other files the resident itself writes there wake nothing. Notices of the request may still
    // come late, as the look after a watch's gap (ADR-1166) ends when the host gets to it, so the
    // write is repeated: one that woke the resident would leave no write without a notice.
    await vi.waitFor(
      async () => {
        notify.mockClear();
        await writeFile(join(root, ".lervo/state/knowledge-resident-cycle.json"), "{}");
        await new Promise((settle) => setTimeout(settle, 500));
        expect(notify).not.toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
    expect(watchedUnder(join(root, "cache"))).toEqual([]);
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

// Repeats the stimulus inside the wait: native registration settles asynchronously, so one write
// made before the watch is live would be lost for good.
const expectNotified = (notify: ReturnType<typeof vi.fn>, path: string) =>
  vi.waitFor(
    async () => {
      await writeFile(path, `${Date.now()}`);
      expect(notify).toHaveBeenCalled();
    },
    { timeout: 10_000 },
  );

// Native recursive watches open the resolved path, so fixtures live under the real temp root.
const temporaryDirectory = async (prefix: string) =>
  mkdtemp(join(await realpath(tmpdir()), prefix));

const resetRecords = () => {
  attempted.length = 0;
  opened.length = 0;
  closed.length = 0;
  failOnce.clear();
};

const linkedWorktree = async () => {
  const main = await temporaryDirectory("lervo-watch-main-");
  const linked = `${main}-linked`;
  await execute("git", ["-C", main, "init"]);
  await writeFile(join(main, "tracked.ts"), "first");
  await execute("git", ["-C", main, "add", "tracked.ts"]);
  await execute("git", [
    "-C",
    main,
    "-c",
    "user.name=Lervo",
    "-c",
    "user.email=lervo@example.invalid",
    "commit",
    "-qm",
    "initial",
  ]);
  await execute("git", ["-C", main, "worktree", "add", "-q", linked]);
  const commonDirectory = resolve(
    linked,
    (await execute("git", ["-C", linked, "rev-parse", "--git-common-dir"])).stdout.trim(),
  );
  const gitDirectory = resolve(
    linked,
    (await execute("git", ["-C", linked, "rev-parse", "--git-dir"])).stdout.trim(),
  );
  return { main, linked, commonDirectory, gitDirectory };
};

const expectBranchUpdateNotifies = (notify: ReturnType<typeof vi.fn>, main: string) =>
  vi.waitFor(
    async () => {
      await execute("git", ["-C", main, "branch", "-f", "observed"]);
      expect(notify).toHaveBeenCalled();
    },
    { timeout: 10_000 },
  );

const churnRepository = async () => {
  const root = await temporaryDirectory("lervo-watch-");
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await mkdir(join(root, "source/nested"), { recursive: true });
    await writeFile(join(root, ".gitignore"), "cache/\n");
    await writeFile(join(root, "source/nested/file.ts"), "first");
    const notify = vi.fn();
    resetRecords();
    stop = await watchRepositoryChanges(root, notify, notify);
    await expectNotified(notify, join(root, "source/nested/file.ts"));
    expect(opened).toEqual([{ directory: root, recursive: true }]);
    // Each of these refreshed or reopened per-directory watches before; on macOS every reopen
    // rebuilt the shared FSEventStream and leaked memory per watched path.
    for (let index = 0; index < 40; index += 1) {
      await mkdir(join(root, `churn/${index}/deep`), { recursive: true });
      await writeFile(join(root, `churn/${index}/deep/file.ts`), "churn");
      await rename(join(root, `churn/${index}`), join(root, `churn/moved-${index}`));
      if (index % 2 === 0) await rm(join(root, `churn/moved-${index}`), { recursive: true });
      if (index % 10 === 0)
        await writeFile(join(root, ".gitignore"), `cache/\nignored-${index}/\n`);
    }
    // A directory created after startup notifies only once a refresh adds it to the filter set.
    await mkdir(join(root, "fresh/inner"), { recursive: true });
    notify.mockClear();
    await expectNotified(notify, join(root, "fresh/inner/file.ts"));
    expect(attempted).toEqual([root]);
    expect(closed).toEqual([]);
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
  }
};

it.each(["directories", "recursive"] as const)(
  "notifies and refreshes for an edit to .git/info/exclude (%s, ADR-0602)",
  async (watchMode) => {
    const root = await mkdtemp(join(tmpdir(), "lervo-watch-exclude-"));
    let stop: (() => void) | undefined;
    try {
      await execute("git", ["-C", root, "init"]);
      await mkdir(join(root, ".git/info"), { recursive: true });
      await writeFile(join(root, "README.md"), "readme");
      const notify = vi.fn();
      stop = await watchRepositoryChanges(root, notify, notify, { watchMode });
      await expectNotified(notify, join(root, ".git/info/exclude"));
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it("selects recursive watching only where per-directory handles leak or are unnecessary", () => {
  expect(defaultRepositoryChangeWatchMode("darwin")).toBe("recursive");
  expect(defaultRepositoryChangeWatchMode("win32")).toBe("recursive");
  expect(defaultRepositoryChangeWatchMode("linux")).toBe("directories");
});

// Only hosts whose default is recursive have a native recursive watch. Elsewhere Node emulates it
// with one watch per directory, and Node 22 ends that watch with `scandir ENOENT` when a directory
// is removed between its event and its read, so churn there tests a mode the product never selects.
it.runIf(defaultRepositoryChangeWatchMode(process.platform) === "recursive")(
  "keeps one recursive handle per repository by default while directories churn",
  churnRepository,
  30_000,
);

// The default where native recursive watching is missing, run on every host. Only a refresh opens a
// watch on a directory made after startup, so this fails when a change no longer schedules one.
it("follows directories made, moved, and removed after startup (directories)", async () => {
  const root = await temporaryDirectory("lervo-watch-");
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await writeFile(join(root, "tracked.ts"), "first");
    const notify = vi.fn();
    const failed = vi.fn();
    stop = await watchRepositoryChanges(root, notify, failed, { watchMode: "directories" });
    await expectNotified(notify, join(root, "tracked.ts"));
    const expectWatched = (directory: string, expected: boolean) =>
      vi.waitFor(() => expect(watched.has(directory)).toBe(expected), { timeout: 10_000 });

    await mkdir(join(root, "made/inner"), { recursive: true });
    await writeFile(join(root, "made/inner/file.ts"), "first");
    await expectWatched(join(root, "made/inner"), true);
    notify.mockClear();
    await expectNotified(notify, join(root, "made/inner/file.ts"));

    await rename(join(root, "made"), join(root, "moved"));
    await expectWatched(join(root, "moved/inner"), true);
    await expectWatched(join(root, "made/inner"), false);
    notify.mockClear();
    await expectNotified(notify, join(root, "moved/inner/file.ts"));

    await rm(join(root, "moved"), { recursive: true });
    await expectWatched(join(root, "moved/inner"), false);
    await mkdir(join(root, "fresh/inner"), { recursive: true });
    await writeFile(join(root, "fresh/inner/file.ts"), "first");
    await expectWatched(join(root, "fresh/inner"), true);
    notify.mockClear();
    await expectNotified(notify, join(root, "fresh/inner/file.ts"));
    expect(failed).not.toHaveBeenCalled();
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

// One write, never repeated: a retry would hide the first file being missed.
const expectFirstWriteNotified = async (notify: ReturnType<typeof vi.fn>, path: string) => {
  notify.mockClear();
  await writeFile(path, "first");
  await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { timeout: 5_000 });
};

/** Longer than the watcher's refresh delay and the native events a change raises. */
const settle = (milliseconds = 800) => new Promise((done) => setTimeout(done, milliseconds));

// Linux never selects recursive watching, which Node emulates there (see the churn test above).
const nativeModes = (["directories", "recursive"] as const).filter(
  (mode) =>
    mode === "directories" || defaultRepositoryChangeWatchMode(process.platform) === "recursive",
);

it.each(nativeModes)(
  "notices the first file put into a directory that was empty, and later edits (%s)",
  async (watchMode) => {
    const root = await temporaryDirectory("lervo-watch-empty-");
    let stop: (() => void) | undefined;
    try {
      await execute("git", ["-C", root, "init"]);
      await writeFile(join(root, ".gitignore"), "cache/\n*.log\n");
      await mkdir(join(root, "source"));
      await writeFile(join(root, "source/tracked.ts"), "first");
      await execute("git", ["-C", root, "add", "source/tracked.ts"]);
      await mkdir(join(root, "before/inner"), { recursive: true });
      await mkdir(join(root, "logs/cache"), { recursive: true });
      await writeFile(join(root, "logs/first.log"), "first");
      const notify = vi.fn();
      const failed = vi.fn();
      stop = await watchRepositoryChanges(root, notify, failed, { watchMode });
      await expectNotified(notify, join(root, "source/tracked.ts"));
      await settle();
      await expectFirstWriteNotified(notify, join(root, "before/inner/file.ts"));

      // Beside a tracked file, below an untracked one, and an empty parent of an empty directory.
      await mkdir(join(root, "source/made"));
      await mkdir(join(root, "fresh/inner"), { recursive: true });
      await mkdir(join(root, "fresh/cache"));
      await mkdir(join(root, "cache/inner"), { recursive: true });
      await writeFile(join(root, "fresh/file.ts"), "first");
      await mkdir(join(root, "outer/middle/inner"), { recursive: true });
      for (const path of [
        "source/made/file.ts",
        "fresh/inner/file.ts",
        "outer/middle/file.ts",
        "outer/middle/inner/file.ts",
      ]) {
        await settle();
        await expectFirstWriteNotified(notify, join(root, path));
        await settle();
        await expectFirstWriteNotified(notify, join(root, path));
      }

      // Ignored directories, and one that holds only ignored files, stay quiet.
      await settle(1_500);
      notify.mockClear();
      for (const path of ["cache/file", "cache/inner/file", "fresh/cache/file", "logs/second.log"])
        await writeFile(join(root, path), "ignored");
      await writeFile(join(root, "logs/cache/file"), "ignored");
      await settle(1_500);
      expect(notify).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

it.each(nativeModes)(
  "notifies again once it covers a new directory, for a file put there before that (%s)",
  async (watchMode) => {
    const root = await temporaryDirectory("lervo-watch-gained-");
    let stop: (() => void) | undefined;
    try {
      await execute("git", ["-C", root, "init"]);
      await writeFile(join(root, "tracked.ts"), "first");
      // What a caller that reads the checkout on every notification last saw.
      let seen: string[] = [];
      const read = () => {
        seen = existsSync(join(root, "made")) ? readdirSync(join(root, "made")) : [];
      };
      const notify = vi.fn(read);
      stop = await watchRepositoryChanges(root, notify, notify, { watchMode });
      await expectNotified(notify, join(root, "tracked.ts"));
      await settle();
      notify.mockClear();
      await mkdir(join(root, "made"));
      await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { interval: 5, timeout: 5_000 });
      await writeFile(join(root, "made/file.ts"), "first");
      await vi.waitFor(() => expect(seen).toEqual(["file.ts"]), { timeout: 5_000 });
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it.each(nativeModes)(
  "covers a directory made inside a new one while the watch reads its scope (%s)",
  async (watchMode) => {
    const root = await temporaryDirectory("lervo-watch-during-");
    let stop: (() => void) | undefined;
    // Its native event ends before the new scope counts, so only another read can find it.
    const makeWhileReading = (directory: string) => {
      scopeReads.afterListing = async () => {
        await mkdir(join(root, directory), { recursive: true });
        await settle(400);
      };
    };
    try {
      await execute("git", ["-C", root, "init"]);
      await mkdir(join(root, "before"));
      const notify = vi.fn();
      makeWhileReading("before/inner");
      stop = await watchRepositoryChanges(root, notify, notify, { watchMode });
      await settle(1_500);
      await expectFirstWriteNotified(notify, join(root, "before/inner/file.ts"));

      await settle(1_500);
      makeWhileReading("made/inner");
      await mkdir(join(root, "made"));
      await vi.waitFor(() => expect(existsSync(join(root, "made/inner"))).toBe(true), {
        timeout: 5_000,
      });
      await settle(1_500);
      await expectFirstWriteNotified(notify, join(root, "made/inner/file.ts"));
    } finally {
      scopeReads.afterListing = undefined;
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it.each(nativeModes)(
  "notices a file put into a directory that was removed and made again at once (%s)",
  async (watchMode) => {
    const root = await temporaryDirectory("lervo-watch-again-");
    let stop: (() => void) | undefined;
    try {
      await execute("git", ["-C", root, "init"]);
      await mkdir(join(root, "generated"));
      await writeFile(join(root, "generated/old.ts"), "first");
      let seen: string[] = [];
      const read = () => {
        seen = existsSync(join(root, "generated")) ? readdirSync(join(root, "generated")) : [];
      };
      const notify = vi.fn(read);
      stop = await watchRepositoryChanges(root, notify, notify, { watchMode });
      await expectNotified(notify, join(root, "generated/old.ts"));
      await settle(1_500);
      await rm(join(root, "generated"), { recursive: true });
      await mkdir(join(root, "generated"));
      // Inside the refresh delay: the old watch is closed and the new one is not open yet.
      await settle(120);
      await writeFile(join(root, "generated/new.ts"), "first");
      await vi.waitFor(() => expect(seen).toEqual(["new.ts"]), { timeout: 5_000 });
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it("opens new watches below a directory that was moved away and made again (directories)", async () => {
  const root = await temporaryDirectory("lervo-watch-swap-");
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await mkdir(join(root, "generated/inner"), { recursive: true });
    await writeFile(join(root, "generated/inner/old.ts"), "first");
    const notify = vi.fn();
    stop = await watchRepositoryChanges(root, notify, notify, { watchMode: "directories" });
    await expectNotified(notify, join(root, "generated/inner/old.ts"));
    await settle(1_500);
    resetRecords();
    await rename(join(root, "generated"), join(root, "previous"));
    await mkdir(join(root, "generated/inner"), { recursive: true });
    // On Linux a watch follows the moved directory, so the old one never sees the new directory.
    await vi.waitFor(
      () => expect(opened.map((item) => item.directory)).toContain(join(root, "generated/inner")),
      { timeout: 5_000 },
    );
    await settle(1_500);
    await expectFirstWriteNotified(notify, join(root, "generated/inner/new.ts"));
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

/** Waits until the watch has read nothing for several refresh delays; fails if it never rests. */
async function readsAtRest(): Promise<number> {
  await vi.waitFor(
    async () => {
      const before = scopeReads.count;
      await settle(1_000);
      expect(scopeReads.count).toBe(before);
    },
    { timeout: 8_000 },
  );
  return scopeReads.count;
}

it.each(nativeModes)(
  "stops reading its scope once a read finds nothing new (%s)",
  async (watchMode) => {
    const root = await temporaryDirectory("lervo-watch-rest-");
    let stop: (() => void) | undefined;
    try {
      // `.lervo/state` is always in scope and is missing here, so its watch can never open.
      await execute("git", ["-C", root, "init"]);
      await writeFile(join(root, "tracked.ts"), "first");
      const notify = vi.fn();
      stop = await watchRepositoryChanges(root, notify, notify, {
        watchMode,
        // Without a commit the repository's digest cannot be read, and each gap would say so.
        digest: () => Promise.resolve("unchanged"),
      });
      const started = await readsAtRest();

      await mkdir(join(root, "made"));
      await vi.waitFor(() => expect(scopeReads.count).toBeGreaterThan(started), { timeout: 5_000 });
      await readsAtRest();
      notify.mockClear();
      await settle(800);
      expect(notify).not.toHaveBeenCalled();
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it("does not look for empty directories inside another repository in the checkout", async () => {
  // Not resolved: on macOS this root is a symbolic link, as a checkout path can be.
  const root = await mkdtemp(join(tmpdir(), "lervo-watch-nested-"));
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await mkdir(join(root, "nested/empty"), { recursive: true });
    await execute("git", ["-C", join(root, "nested"), "init"]);
    await mkdir(join(root, "empty"));
    await mkdir(join(root, ":(name)/inner"), { recursive: true });
    stop = await watchRepositoryChanges(root, vi.fn(), vi.fn(), { watchMode: "directories" });
    expect(watched.has(join(root, "empty"))).toBe(true);
    expect(watched.has(join(root, ":(name)/inner"))).toBe(true);
    expect(watchedUnder(join(root, "nested"))).toEqual([]);
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("watches a linked worktree and its outside common Git directory once each", async () => {
  const { main, linked, commonDirectory } = await linkedWorktree();
  let stop: (() => void) | undefined;
  try {
    const notify = vi.fn();
    resetRecords();
    stop = await watchRepositoryChanges(linked, notify, notify, {
      watchMode: "recursive",
    });
    // The worktree's own Git directory lies inside the common directory, so it needs no handle.
    expect(opened).toEqual([
      { directory: linked, recursive: true },
      { directory: commonDirectory, recursive: true },
    ]);
    await expectNotified(notify, join(linked, "tracked.ts"));
    notify.mockClear();
    await expectBranchUpdateNotifies(notify, main);
  } finally {
    stop?.();
    await rm(linked, { recursive: true, force: true });
    await rm(main, { recursive: true, force: true });
  }
}, 30_000);

it("reopens a missing outside Git directory on refresh without reopening open handles", async () => {
  const { main, linked, commonDirectory, gitDirectory } = await linkedWorktree();
  let stop: (() => void) | undefined;
  try {
    const notify = vi.fn();
    resetRecords();
    failOnce.add(commonDirectory);
    stop = await watchRepositoryChanges(linked, notify, notify, {
      watchMode: "recursive",
    });
    // Without the common directory, the worktree's Git directory needs its own handle; it stays
    // open after the retry because closing it would rebuild the native stream.
    expect(opened).toEqual([
      { directory: linked, recursive: true },
      { directory: gitDirectory, recursive: true },
    ]);
    // The read after the first retries the missing base. Its earlier changes were not reported, so
    // the caller is told to read once the watch has begun.
    await vi.waitFor(
      () => expect(opened).toContainEqual({ directory: commonDirectory, recursive: true }),
      { timeout: 10_000 },
    );
    await vi.waitFor(() => expect(notify).toHaveBeenCalled(), { timeout: 5_000 });
    notify.mockClear();
    await expectBranchUpdateNotifies(notify, main);
    await mkdir(join(linked, "fresh/inner"), { recursive: true });
    notify.mockClear();
    await expectNotified(notify, join(linked, "fresh/inner/file.ts"));
    expect(attempted).toEqual([linked, commonDirectory, gitDirectory, commonDirectory]);
    expect(closed).toEqual([]);
  } finally {
    stop?.();
    await rm(linked, { recursive: true, force: true });
    await rm(main, { recursive: true, force: true });
  }
}, 30_000);

it("watches runtime state linked outside the worktree at its real target", async () => {
  const root = await temporaryDirectory("lervo-watch-");
  const target = await temporaryDirectory("lervo-watch-state-");
  let stop: (() => void) | undefined;
  try {
    await execute("git", ["-C", root, "init"]);
    await mkdir(join(root, ".lervo"));
    await symlink(target, join(root, ".lervo/state"));
    await writeFile(join(root, ".gitignore"), ".lervo/state\n");
    await writeFile(join(root, "tracked.ts"), "first");
    const notify = vi.fn();
    resetRecords();
    stop = await watchRepositoryChanges(root, notify, notify, {
      watchMode: "recursive",
    });
    expect(opened).toEqual([
      { directory: root, recursive: true },
      { directory: target, recursive: true },
    ]);
    await expectNotified(notify, join(root, "tracked.ts"));
    notify.mockClear();
    await vi.waitFor(
      async () => {
        await writeFile(join(root, ".lervo/state/request.next"), "hint");
        await rename(
          join(root, ".lervo/state/request.next"),
          join(root, ".lervo/state/repository-replica-request.json"),
        );
        expect(notify).toHaveBeenCalled();
      },
      { timeout: 10_000 },
    );
  } finally {
    stop?.();
    await rm(root, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
}, 30_000);
