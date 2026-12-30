import { beforeEach, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({
  health: vi.fn(),
  snapshot: vi.fn(),
  cached: vi.fn(),
  head: vi.fn(),
  recorded: vi.fn(),
  record: vi.fn(),
  scan: vi.fn(),
}));
vi.mock("../src/repository-health-prefetch.js", () => ({
  prefetchRepositoryHealth: ports.health,
}));
vi.mock("../src/terminal-knowledge-snapshot.js", () => ({
  terminalKnowledgeSnapshotId: ports.snapshot,
  cachedKnowledgeSnapshotRevision: ports.cached,
}));
vi.mock("../src/terminal-knowledge-lifecycle-cache.js", () => ({
  readRecordedKnowledgeLifecycle: ports.recorded,
}));
vi.mock("../src/terminal-knowledge-lifecycle-inspection.js", () => ({
  recordRepositoryKnowledgeLifecycle: ports.record,
}));
vi.mock("@lervo/repository-knowledge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-knowledge")>()),
  snapshotConfiguredKeepingFiles: ports.scan,
}));
vi.mock("@lervo/repository-knowledge-runtime", () => ({
  repositoryHeadIdentity: ports.head,
}));

import { prefetchResidentProjections as prefetch } from "../src/resident-projection-prefetch.js";

const keepReadings = vi.fn();
const prefetchResidentProjections = (checkout: string) => prefetch(checkout, null, keepReadings);

let root = 0;
let cache: string | null;
beforeEach(() => {
  root += 1;
  cache = "sha256:before-commit";
  ports.health.mockReset().mockResolvedValue({ revision: "sha256:after-commit", failure: null });
  ports.cached.mockReset().mockImplementation(async () => cache);
  ports.snapshot.mockReset().mockImplementation(async (_root: string, revision: string) => {
    cache = revision;
    return "ksnap_000000000000000000000000";
  });
  ports.recorded.mockReset().mockResolvedValue({ current: true, recordedAt: new Date() });
  ports.record.mockReset().mockResolvedValue("recorded");
  ports.head.mockReset().mockReturnValue({ head: "ref", ref: ["1", "1"], packedRefs: null });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("prefetches the prompt snapshot once a commit moved HEAD, reusing the health walk", async () => {
  const checkout = `/fixture-${root}`;
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledWith(
    checkout,
    "sha256:after-commit",
    expect.any(Function),
  );
  // Nothing moved: no scan. An index rewrite alone (git status, git add) is no commit either.
  ports.head.mockReturnValue({ head: "ref", ref: ["1", "1"], packedRefs: null, index: ["9", "9"] });
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(1);
  ports.head.mockReturnValue({ head: "ref", ref: ["2", "2"], packedRefs: null });
  ports.health.mockResolvedValue({ revision: "sha256:second-commit", failure: null });
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(2);
});

it("scans for the prompt snapshot from kept readings and tells what they could not store", async () => {
  const unstoredPreparationCaches = [
    { cache: "file-reads", code: "preparation_cache_directory_unsafe" },
  ];
  ports.scan.mockResolvedValue({
    snapshotId: "ksnap_111111111111111111111111",
    unstoredPreparationCaches,
  });
  ports.snapshot.mockImplementationOnce(
    async (checkout: string, _revision: string, scan: (root: string) => Promise<unknown>) =>
      scan(checkout),
  );
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.scan).toHaveBeenCalledExactlyOnceWith(`/fixture-${root}`);
  expect(keepReadings).toHaveBeenCalledExactlyOnceWith(unstoredPreparationCaches);
});

it("tries again while a scan's result stayed out of the cache", async () => {
  const checkout = `/fixture-${root}`;
  // A concurrent edit keeps the scan's revision out of the cache.
  ports.snapshot.mockResolvedValueOnce("ksnap_000000000000000000000000");
  await prefetchResidentProjections(checkout);
  await settle();
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(2);
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(2);
});

it("skips a checkout never prompted, and one whose cache already holds the revision", async () => {
  cache = null;
  await prefetchResidentProjections(`/fixture-${root}`);
  cache = "sha256:after-commit";
  await prefetchResidentProjections(`/fixture-${root}-b`);
  await settle();
  expect(ports.snapshot).not.toHaveBeenCalled();
});

it("never waits for the scan and runs one at a time across checkouts", async () => {
  let finish!: () => void;
  ports.snapshot.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  await expect(prefetchResidentProjections(`/fixture-${root}`)).resolves.toBeUndefined();
  await prefetchResidentProjections(`/fixture-${root}-other`);
  expect(ports.snapshot).toHaveBeenCalledTimes(1);
  finish();
  await settle();
});

it("keeps a health failure visible and skips the scan without a readable HEAD", async () => {
  ports.health.mockRejectedValueOnce(new Error("health failed"));
  await expect(prefetchResidentProjections(`/fixture-${root}`)).rejects.toThrow("health failed");
  ports.head.mockImplementation(() => {
    throw new Error("no git directory");
  });
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.snapshot).not.toHaveBeenCalled();
});

// Orin on #1923: a record the health prefetch could not write failed the refresh before the scan,
// so the next prompt paid the full scan. The failure now comes after the scan started.
it("starts the scan before reporting a health step that failed after publishing", async () => {
  const failure = new Error("unshown stops record not written");
  ports.health.mockResolvedValueOnce({ revision: "sha256:after-commit", failure });
  await expect(prefetchResidentProjections(`/fixture-${root}`)).rejects.toBe(failure);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledWith(
    `/fixture-${root}`,
    "sha256:after-commit",
    expect.any(Function),
  );
});

const HOUR = 60 * 60_000;
const recordedAgo = (milliseconds: number) => ({
  current: false,
  recordedAt: new Date(Date.now() - milliseconds),
});

it("records the lifecycle again once the recorded one is earlier and an hour old", async () => {
  cache = "sha256:after-commit";
  ports.recorded.mockResolvedValue(recordedAgo(HOUR - 60_000));
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.record).not.toHaveBeenCalled();

  ports.recorded.mockResolvedValue(recordedAgo(HOUR + 60_000));
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.record).toHaveBeenCalledExactlyOnceWith(
    `/fixture-${root}`,
    "sha256:after-commit",
    keepReadings,
  );
});

it("tries a checkout's lifecycle once an hour even when nothing was kept", async () => {
  cache = "sha256:after-commit";
  ports.recorded.mockResolvedValue(null);
  ports.record.mockRejectedValue(new Error("unreadable repository"));
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.record).toHaveBeenCalledTimes(1);
});

it("tries a discarded recording again after ten minutes, and a failed one after an hour", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    cache = "sha256:after-commit";
    const checkout = `/fixture-${root}`;
    ports.recorded.mockResolvedValue(recordedAgo(2 * HOUR));
    const refreshAfter = async (milliseconds: number) => {
      vi.setSystemTime(Date.now() + milliseconds);
      await prefetchResidentProjections(checkout);
      await settle();
      return ports.record.mock.calls.length;
    };
    ports.record.mockResolvedValueOnce("repository_changed").mockResolvedValue("not_recorded");
    expect(await refreshAfter(0)).toBe(1);
    expect(await refreshAfter(9 * 60_000)).toBe(1);
    expect(await refreshAfter(60_000)).toBe(2);
    expect(await refreshAfter(59 * 60_000)).toBe(2);
    expect(await refreshAfter(60_000)).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});

it("records again when the recorded time lies in the future", async () => {
  cache = "sha256:after-commit";
  ports.recorded.mockResolvedValue(recordedAgo(-24 * HOUR));
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  await prefetchResidentProjections(`/fixture-${root}`);
  await settle();
  expect(ports.record).toHaveBeenCalledTimes(1);
});

it("leaves the lifecycle for a later refresh while a snapshot scan runs", async () => {
  let finish!: () => void;
  ports.snapshot.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
  ports.recorded.mockResolvedValue(recordedAgo(2 * HOUR));
  await prefetchResidentProjections(`/fixture-${root}`);
  expect(ports.record).not.toHaveBeenCalled();
  finish();
  await settle();
  cache = "sha256:after-commit";
  await prefetchResidentProjections(`/fixture-${root}`);
  expect(ports.record).toHaveBeenCalledTimes(1);
  await settle();
});
