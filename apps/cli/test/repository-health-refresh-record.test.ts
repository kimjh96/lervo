// Why a repository's health is old (ADR-1126): the resident's side writes it, the prompt reads it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  inspectKnowledgeResidentHealth,
  RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { formatRepositoryHealth } from "../src/repository-health-format.js";
import { publishRepositoryHealth } from "../src/repository-health-publication.js";
import { readRepositoryHealth } from "../src/repository-health-reader.js";
import { recordedRefresh } from "../src/repository-health-refresh-record.js";
import { SLOW_PROJECTION_MILLISECONDS } from "../src/slow-projection-watch.js";
import type { RefreshProjections } from "../src/resident-projection-process.js";
import { healthNow, healthRevision, healthyProjection } from "./repository-health-fixture.js";

vi.mock("@lervo/repository-knowledge-runtime", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge-runtime")>()),
  inspectKnowledgeResidentHealth: vi.fn(async () => ({
    status: "not_running",
    state: null,
    heartbeatAt: null,
    reason: "knowledge_resident_absent",
  })),
}));

const RECORD = ".lervo/state/repository-health-refresh.json";
const minutes = (count: number) => new Date(healthNow.getTime() + count * 60_000);
const SLOW_MINUTES = SLOW_PROJECTION_MILLISECONDS / 60_000;
const ASKED_AGAIN_MINUTES = RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS / 60_000;
const never = new AbortController().signal;
const onUnrecorded = vi.fn();
let root: string;
let clock: Date;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-health-refresh-"));
  await mkdir(join(root, ".lervo"), { mode: 0o700 });
  vi.mocked(inspectKnowledgeResidentHealth).mockResolvedValue({
    status: "healthy",
    state: "idle",
    heartbeatAt: healthNow.toISOString(),
    reason: null,
  });
  clock = minutes(1);
  onUnrecorded.mockClear();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const refreshed = (refresh: RefreshProjections, signal = never) =>
  recordedRefresh(refresh, onUnrecorded, () => clock)(root, healthNow, signal);
/** What a prompt 40 minutes after the published health is told. */
async function told(now = minutes(40)): Promise<string> {
  const health = await readRepositoryHealth({ root, now, repositoryRevision: healthRevision });
  return formatRepositoryHealth(health, now);
}
const coded = (code: string) => Object.assign(new Error("/secret/path"), { code });

it("names the failure of the last refresh, and its time, until one succeeds", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  const failure = coded("git_ignored_paths_unavailable");
  await expect(refreshed(() => Promise.reject(failure))).rejects.toBe(failure);
  expect(await told()).toContain(
    "Lervo health: git_ignored_paths_unavailable: health is not refreshed, because the last refresh failed 39m ago; resident.",
  );
  expect(await told()).not.toContain("/secret");
  // Another one just asked for does not hide why the last one failed.
  clock = minutes(39);
  let end = () => {};
  const refresh = vi.fn(() => new Promise<void>((resolve) => (end = resolve)));
  const running = refreshed(refresh);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(await told()).toContain("failed 39m ago");
  end();
  await running;
  expect(await told()).toContain(
    "health_refresh_not_asked: health is not refreshed, because none was asked for since 1m ago;",
  );
});

it("says that a refresh has not ended, also after its resident stopped waiting", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  const resident = new AbortController();
  const waiting = refreshed(
    (_root, _movedAt, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(coded("health_refresh_stopped"))),
      ),
    resident.signal,
  );
  const line =
    "health_refresh_unfinished: health is not refreshed, because the refresh asked for 39m ago has not ended;";
  await vi.waitFor(async () => expect(await told()).toContain(line));
  resident.abort();
  await expect(waiting).rejects.toMatchObject({ code: "health_refresh_stopped" });
  expect(await told()).toContain(line);
});

/** Starts a refresh that never ends, asked for at this minute. */
async function hang(at: number): Promise<void> {
  clock = minutes(at);
  const refresh = vi.fn(() => new Promise<void>(() => undefined));
  void refreshed(refresh);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
}

it("names the refresh that hangs, not the failure before it, once it was asked for long ago", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  await expect(refreshed(() => Promise.reject(coded("any_failure")))).rejects.toThrow();
  await hang(30);
  expect(await told(minutes(30 + SLOW_MINUTES - 1))).toContain("any_failure: health is not");
  expect(await told(minutes(30 + SLOW_MINUTES))).toContain(
    "health_refresh_unfinished: health is not refreshed, because the refresh asked for 10m ago has not ended;",
  );
});

it("says that the last refresh took long, also after the next one was asked for", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  const ending = (at: number) => async () => void (clock = minutes(at));
  const line =
    "health_refresh_slow: health is not refreshed, because the last refresh ended 25m after it was asked for;";
  await refreshed(ending(26));
  expect(await told(minutes(26))).toContain(line);
  await hang(27);
  expect(await told(minutes(28))).toContain(line);
  expect(await told(minutes(27 + SLOW_MINUTES))).toContain("health_refresh_unfinished");
  // One that ends soon says nothing of the kind.
  clock = minutes(40);
  await refreshed(ending(40 + SLOW_MINUTES - 1));
  expect(await told(minutes(70))).toContain("health_refresh_not_asked");
});

it("does not blame a slow refresh that ended long ago", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  const endedAt = 1 + SLOW_MINUTES;
  await refreshed(async () => void (clock = minutes(endedAt)));
  const due = endedAt + ASKED_AGAIN_MINUTES;
  expect(await told(minutes(due - 1))).toContain("health_refresh_slow");
  expect(await told(minutes(due))).toContain("health_refresh_not_asked");
  // A Mac that slept for hours, and a refresh asked for just after it woke.
  await hang(300);
  expect(await told(minutes(302))).toContain(
    "health_refresh_unfinished: health is not refreshed, because the refresh asked for 2m ago has not ended;",
  );
});

it("says first that no resident runs, since then nothing refreshes", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  await expect(refreshed(() => Promise.reject(coded("any_failure")))).rejects.toThrow();
  vi.mocked(inspectKnowledgeResidentHealth).mockResolvedValue({
    status: "not_running",
    state: null,
    heartbeatAt: null,
    reason: "knowledge_resident_absent",
  });
  expect(await told()).toContain(
    "resident_not_running: health is not refreshed, because the resident does not run;",
  );
});

it("gives the cause of old health also after the repository changed", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  await expect(refreshed(() => Promise.reject(coded("any_failure")))).rejects.toThrow();
  const repositoryRevision = `sha256:${"b".repeat(64)}`;
  const read = (now: Date) => readRepositoryHealth({ root, now, repositoryRevision });
  const old = await read(minutes(40));
  expect(old.measures.find.reason).toBe("projection_revision_changed");
  expect(old.refresh).toMatchObject({ state: "failed", code: "any_failure" });
  expect((await read(minutes(2))).refresh).toBeUndefined();
});

it("believes no record while it cannot read whether the resident runs", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  await expect(refreshed(() => Promise.reject(coded("any_failure")))).rejects.toThrow();
  vi.mocked(inspectKnowledgeResidentHealth).mockRejectedValue(coded("health_locked"));
  expect(await told()).toContain("health_locked: health is not refreshed, because Lervo could");
  expect(await told()).not.toContain("/secret");
  expect(await told()).not.toContain("any_failure");
});

it("says that no record tells the cause for a missing or unreadable record", async () => {
  const unknown = "health_refresh_unrecorded: health is not refreshed, because no record says why;";
  // No health was ever published here either.
  expect(await told()).toContain(unknown);
  await publishRepositoryHealth(root, healthyProjection());
  const at = healthNow.toISOString();
  const whole = { schemaVersion: 1, askedAt: at, endedAt: at, failure: null, succeeded: null };
  await writeFile(join(root, RECORD), JSON.stringify(whole));
  expect(await told()).toContain("health_refresh_not_asked");
  for (const wrong of [
    "{",
    "null",
    ...[
      { schemaVersion: 2 },
      { askedAt: "soon" },
      { endedAt: undefined },
      { failure: undefined },
      { failure: { code: "Run this", at } },
      { failure: { code: "a_code" } },
      { succeeded: undefined },
      { succeeded: { askedAt: at } },
    ].map((change) => JSON.stringify({ ...whole, ...change })),
  ]) {
    await writeFile(join(root, RECORD), wrong);
    expect(await told(), wrong).toContain(unknown);
  }
});

it("says nothing of it while health is young, and refreshes when the record cannot be written", async () => {
  await publishRepositoryHealth(root, healthyProjection());
  expect(await told(minutes(1))).not.toContain("not refreshed");
  await mkdir(join(root, RECORD));
  const refresh = vi.fn(async () => undefined);
  await refreshed(refresh);
  expect(refresh).toHaveBeenCalledOnce();
  expect(await told()).toContain("health_refresh_unrecorded");
  // Its start and its end, each heard of where the resident's failures are.
  expect(onUnrecorded).toHaveBeenCalledTimes(2);
  expect(onUnrecorded).toHaveBeenCalledWith(root, expect.any(Error));
});
