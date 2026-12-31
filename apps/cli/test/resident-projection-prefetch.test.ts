import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ports = vi.hoisted(() => ({
  health: vi.fn(),
  snapshot: vi.fn(),
  cached: vi.fn(),
  head: vi.fn(),
  recorded: vi.fn(),
  record: vi.fn(),
  bundle: vi.fn(),
  left: vi.fn(),
  keep: vi.fn(),
}));
vi.mock("../src/checkout-bundle-refresh.js", () => ({
  refreshCheckoutBundle: ports.bundle,
  leftByKilledWrites: ports.left,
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
vi.mock("../src/knowledge-lifecycle-recording-failures.js", () => ({
  keepKnowledgeLifecycleRecording: ports.keep,
}));
vi.mock("@lervo/repository-knowledge-runtime", () => ({
  repositoryHeadIdentity: ports.head,
}));

import { prefetchResidentProjections as prefetch } from "../src/resident-projection-prefetch.js";

const keepReadings = vi.fn();
const tellBundleRefresh = vi.fn();
const tellUnkept = vi.fn();
const prefetchResidentProjections = (checkout: string) =>
  prefetch(checkout, null, keepReadings, tellBundleRefresh, tellUnkept);

let root = 0;
let cache: string | null;
beforeEach(() => {
  root += 1;
  cache = "sha256:before-commit";
  ports.health
    .mockReset()
    .mockResolvedValue({ repository: { revision: "sha256:after-commit" }, failure: null });
  ports.cached.mockReset().mockImplementation(async () => cache);
  ports.snapshot.mockReset().mockImplementation(async (_root: string, revision: string) => {
    cache = revision;
    return "ksnap_000000000000000000000000";
  });
  ports.recorded.mockReset().mockResolvedValue({ current: true, recordedAt: new Date() });
  ports.record.mockReset().mockResolvedValue({ status: "recorded" });
  ports.keep.mockReset().mockResolvedValue(undefined);
  ports.bundle.mockReset().mockResolvedValue({ status: "current" });
  ports.left.mockReset().mockResolvedValue({ status: "left", folders: [] });
  tellBundleRefresh.mockReset();
  ports.head.mockReset().mockReturnValue({ head: "ref", ref: ["1", "1"], packedRefs: null });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("prefetches the prompt snapshot once a commit moved HEAD, reusing the health walk", async () => {
  const checkout = `/fixture-${root}`;
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledExactlyOnceWith(checkout, "sha256:after-commit");
  // Nothing moved: no scan. An index rewrite alone (git status, git add) is no commit either.
  ports.head.mockReturnValue({ head: "ref", ref: ["1", "1"], packedRefs: null, index: ["9", "9"] });
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(1);
  ports.head.mockReturnValue({ head: "ref", ref: ["2", "2"], packedRefs: null });
  ports.health.mockResolvedValue({
    repository: { revision: "sha256:second-commit" },
    failure: null,
  });
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledTimes(2);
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
  ports.health.mockResolvedValueOnce({ repository: { revision: "sha256:after-commit" }, failure });
  await expect(prefetchResidentProjections(`/fixture-${root}`)).rejects.toBe(failure);
  await settle();
  expect(ports.snapshot).toHaveBeenCalledWith(`/fixture-${root}`, "sha256:after-commit");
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

const NOT_RECORDED = { status: "not_recorded", code: "knowledge_source_limit_exceeded" };

it("keeps what came of each recording, and the end of a failure a command recorded past", async () => {
  cache = "sha256:after-commit";
  const checkout = `/fixture-${root}`;
  ports.recorded.mockResolvedValue(null);
  ports.record.mockResolvedValue(NOT_RECORDED);
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.keep.mock.calls).toEqual([[checkout, NOT_RECORDED, tellUnkept]]);

  // Within the hour nothing is tried, and the entry is still an earlier one: the failure stands.
  await prefetchResidentProjections(checkout);
  await settle();
  expect(ports.keep).toHaveBeenCalledTimes(1);

  ports.recorded.mockResolvedValue({ current: true, recordedAt: new Date() });
  await prefetchResidentProjections(checkout);
  expect(ports.record).toHaveBeenCalledTimes(1);
  expect(ports.keep).toHaveBeenLastCalledWith(checkout, { status: "recorded" }, tellUnkept);
});

it("tries a checkout's lifecycle once an hour even when nothing was kept", async () => {
  cache = "sha256:after-commit";
  ports.recorded.mockResolvedValue(null);
  ports.record.mockResolvedValue(NOT_RECORDED);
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
    ports.record
      .mockResolvedValueOnce({ status: "repository_changed" })
      .mockResolvedValue(NOT_RECORDED);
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
  await settle();
  expect(ports.record).toHaveBeenCalledTimes(1);
});

describe("the checkout's generated knowledge (ADR-1139)", () => {
  const checkout = () => `/fixture-${root}`;
  const moveTo = (revision: string) => {
    cache = revision;
    ports.health.mockResolvedValue({ repository: { revision }, failure: null });
  };
  /** Refreshes after `minutes` more and answers how often the bundle was looked at so far. */
  const looksAfter = async (minutes: number) => {
    vi.setSystemTime(Date.now() + minutes * 60_000);
    await prefetchResidentProjections(checkout());
    await settle();
    return ports.bundle.mock.calls.length;
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    moveTo("sha256:first");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is looked at again only once the revision moved and an hour passed", async () => {
    expect(await looksAfter(0)).toBe(1);
    expect(await looksAfter(120)).toBe(1);
    moveTo("sha256:second");
    expect(await looksAfter(0)).toBe(2);
    moveTo("sha256:third");
    expect(await looksAfter(59)).toBe(2);
    expect(await looksAfter(1)).toBe(3);
    expect(ports.bundle).toHaveBeenCalledWith(checkout());
    expect(tellBundleRefresh).not.toHaveBeenCalled();
  });

  it("is looked at every hour while a failure or the owner's hold keeps it back", async () => {
    const failed = { status: "failed", code: "knowledge_plan_stale", detail: null };
    const ownerHold = { status: "held", code: "repository_owner_hold" };
    const blocked = { status: "held", code: "knowledge_plan_blocked" };
    ports.bundle
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(ownerHold)
      .mockResolvedValueOnce(blocked);
    expect(await looksAfter(0)).toBe(1);
    expect(await looksAfter(59)).toBe(1);
    expect(await looksAfter(1)).toBe(2);
    expect(await looksAfter(60)).toBe(3);
    // Only a changed file can end what holds a plan back.
    expect(await looksAfter(60)).toBe(3);
    expect(tellBundleRefresh.mock.calls).toEqual(
      [failed, ownerHold, blocked].map((refresh) => [checkout(), refresh]),
    );
  });

  it("tells what killed writes left, after the rebuild and also beside a current bundle", async () => {
    const left = { status: "left", folders: [".lervo/state/knowledge/apply-1-a"] };
    const rebuilt = { status: "rebuilt", files: 3 };
    ports.left.mockImplementation(async () => {
      expect(ports.bundle.mock.settledResults.at(-1)?.type).toBe("fulfilled");
      return left;
    });
    expect(await looksAfter(0)).toBe(1);
    ports.bundle.mockResolvedValueOnce(rebuilt);
    moveTo("sha256:second");
    expect(await looksAfter(60)).toBe(2);
    expect(tellBundleRefresh.mock.calls).toEqual(
      [left, rebuilt, left].map((news) => [checkout(), news]),
    );
  });

  it("looks again within the hour's step when what killed writes left could not be read", async () => {
    const unread = { status: "left_unread", code: "EACCES", detail: null };
    ports.left.mockResolvedValueOnce(unread);
    expect(await looksAfter(0)).toBe(1);
    expect(await looksAfter(60)).toBe(2);
    expect(await looksAfter(60)).toBe(2);
    expect(tellBundleRefresh.mock.calls).toEqual([[checkout(), unread]]);
  });

  it("is not looked at when only the lifecycle has to be recorded again", async () => {
    expect(await looksAfter(0)).toBe(1);
    const recorded = ports.record.mock.calls.length;
    ports.recorded.mockResolvedValue(recordedAgo(2 * HOUR));
    expect(await looksAfter(120)).toBe(1);
    expect(ports.record).toHaveBeenCalledTimes(recorded + 1);
  });

  it("is rebuilt before the lifecycle is recorded, in the one slot of every checkout", async () => {
    let finish!: (refresh: unknown) => void;
    ports.recorded.mockResolvedValue(null);
    ports.bundle.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await prefetchResidentProjections(checkout());
    await prefetchResidentProjections(`${checkout()}-other`);
    expect([ports.bundle.mock.calls.length, ports.record.mock.calls.length]).toEqual([1, 0]);
    finish({ status: "rebuilt", files: 26 });
    await settle();
    expect(ports.record).toHaveBeenCalledTimes(1);
    expect(tellBundleRefresh).toHaveBeenCalledExactlyOnceWith(checkout(), {
      status: "rebuilt",
      files: 26,
    });
  });
});
