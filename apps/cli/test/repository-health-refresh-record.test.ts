// Why a repository's health is old (ADR-1126): the resident's side writes it, the prompt reads it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { inspectKnowledgeResidentHealth } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { formatRepositoryHealth } from "../src/repository-health-format.js";
import { publishRepositoryHealth } from "../src/repository-health-publication.js";
import { readRepositoryHealth } from "../src/repository-health-reader.js";
import { recordedRefresh } from "../src/repository-health-refresh-record.js";
import type { RefreshProjections } from "../src/resident-projection-process.js";
import { healthNow, healthRevision, healthyProjection } from "./repository-health-fixture.js";

vi.mock("@lervo/repository-knowledge-runtime", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge-runtime")>()),
  inspectKnowledgeResidentHealth: vi.fn(async () => null),
}));

const RECORD = ".lervo/state/repository-health-refresh.json";
const minutes = (count: number) => new Date(healthNow.getTime() + count * 60_000);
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
  // Another one under way does not hide why the last one failed.
  clock = minutes(30);
  let end = () => {};
  const refresh = vi.fn(() => new Promise<void>((resolve) => (end = resolve)));
  const running = refreshed(refresh);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(await told()).toContain("failed 39m ago");
  end();
  await running;
  expect(await told()).toContain(
    "health_refresh_not_asked: health is not refreshed, because none was asked for since 10m ago;",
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
  vi.mocked(inspectKnowledgeResidentHealth).mockRejectedValue(new Error("locked"));
  expect(await told()).toContain("resident_unread: health is not refreshed, because Lervo could");
  expect(await told()).not.toContain("any_failure");
});

it("says that no record tells the cause for a missing or unreadable record", async () => {
  const unknown = "health_refresh_unrecorded: health is not refreshed, because no record says why;";
  // No health was ever published here either.
  expect(await told()).toContain(unknown);
  await publishRepositoryHealth(root, healthyProjection());
  const at = healthNow.toISOString();
  for (const wrong of [
    "{",
    "null",
    JSON.stringify({ schemaVersion: 2, askedAt: at, endedAt: null, failure: null }),
    JSON.stringify({ schemaVersion: 1, askedAt: "soon", endedAt: null, failure: null }),
    JSON.stringify({ schemaVersion: 1, askedAt: at, failure: null }),
    JSON.stringify({ schemaVersion: 1, askedAt: at, endedAt: null }),
    JSON.stringify({
      schemaVersion: 1,
      askedAt: at,
      endedAt: at,
      failure: { code: "Run this", at },
    }),
    JSON.stringify({ schemaVersion: 1, askedAt: at, endedAt: at, failure: { code: "a_code" } }),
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
