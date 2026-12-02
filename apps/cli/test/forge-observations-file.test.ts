import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reviewCommentsOn, type ForgeObservation } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearForgeObservationMarker,
  forgeObservationMarkersDirectory,
  keepForgeHookRecordsAfter,
  leaveForgeObservationMarker,
  settleForgeObservationMarker,
  readForgeObservations,
  recordForgeObservations,
} from "../src/forge-observations-file.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function file(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lervo-forge-observations-"));
  roots.push(root);
  return join(root, "forge-observations.json");
}

const juno = `agt_${"a".repeat(24)}`;
const orin = `agt_${"b".repeat(24)}`;
const now = new Date("2026-12-01T10:10:00.000Z");
const review = (agentId: string | null, occurredAt: string): ForgeObservation => ({
  anchor: { kind: "pull_request", repository: "kimjh96/lervo", number: 908 },
  event: "review_commented",
  agentId,
  source: "hook",
  occurredAt,
});

describe("the forge observation file", () => {
  it("reads a missing file as no observations", async () => {
    expect(await readForgeObservations(await file())).toEqual({
      observations: [],
      hookEvictedThrough: null,
      keepHooksAfter: null,
    });
  });

  it("keeps what every session's hook adds, oldest first, without command or body text", async () => {
    const path = await file();
    await Promise.all([
      recordForgeObservations(path, [review(juno, "2026-12-01T10:00:02.000Z")], now),
      recordForgeObservations(path, [review(null, "2026-12-01T10:00:01.000Z")], now),
    ]);
    expect((await readForgeObservations(path))?.observations).toEqual([
      review(null, "2026-12-01T10:00:01.000Z"),
      review(juno, "2026-12-01T10:00:02.000Z"),
    ]);
    expect(Object.keys(JSON.parse(await readFile(path, "utf8")))).toEqual([
      "schemaVersion",
      "observations",
      "hookEvictedThrough",
      "keepHooksAfter",
    ]);
  });

  it("reads a corrupt file, or one with a record that is not one, as unreadable", async () => {
    const path = await file();
    await writeFile(path, "{ not json", { mode: 0o600 });
    expect(await readForgeObservations(path)).toBeNull();
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, observations: [{ event: "pr_merged" }] }),
      { mode: 0o600 },
    );
    expect(await readForgeObservations(path)).toBeNull();
    // The next record replaces the unreadable cache, and every record it lost is behind the
    // watermark, so a comment of the shared account from before now is never someone else's.
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:00:03.000Z")], now);
    expect(await readForgeObservations(path)).toEqual({
      observations: [review(juno, "2026-12-01T10:00:03.000Z")],
      hookEvictedThrough: now.toISOString(),
      keepHooksAfter: null,
    });
  });

  it("never lets a recreated file's lost hook record end its holder's own wait", async () => {
    const path = await file();
    await writeFile(path, "{ not json", { mode: 0o600 });
    // The file is recreated; Juno's hook record of its own review at 10:00 was in what was lost.
    await recordForgeObservations(path, [review(orin, "2026-12-01T10:05:00.000Z")], now);
    // The next poll reads Juno's review again, as the shared account's, with no hook record.
    await recordForgeObservations(
      path,
      [
        {
          ...review(null, "2026-12-01T10:00:00.000Z"),
          source: "poll",
          forgeId: "PRR_juno",
          ownAccount: true,
        },
      ],
      now,
    );
    const log = await readForgeObservations(path);
    if (log === null) throw new Error("unreadable");
    // Orin's hook record names no polled comment, so it is no comment at all.
    expect(reviewCommentsOn(log, { repository: "kimjh96/lervo", number: 908 })).toEqual([
      { at: "2026-12-01T10:00:00.000Z", authorAgentId: null, unattributed: true },
    ]);
  });

  it("keeps hook records after the oldest open review wait past 7 days", async () => {
    const path = await file();
    await keepForgeHookRecordsAfter(path, "2026-11-20T00:00:00.000Z", now);
    await recordForgeObservations(path, [review(juno, "2026-11-21T00:00:00.000Z")], now);
    expect((await readForgeObservations(path))?.observations).toHaveLength(1);
    // Once no review wait is open, the old record goes and the watermark marks it.
    await keepForgeHookRecordsAfter(path, null, now);
    expect(await readForgeObservations(path)).toEqual({
      observations: [],
      hookEvictedThrough: "2026-11-21T00:00:00.000Z",
      keepHooksAfter: null,
    });
  });

  it("reads a marker a failed handler left as an unknown session's window", async () => {
    const path = await file();
    const pullRequest = { repository: "kimjh96/lervo", number: 908 };
    const ownComment = (occurredAt: string): ForgeObservation => ({
      ...review(null, occurredAt),
      source: "poll",
      forgeId: `PRR_${occurredAt.replace(/\W/gu, "")}`,
      ownAccount: true,
    });
    await recordForgeObservations(path, [ownComment("2026-12-01T10:05:00.000Z")], now);
    const before = await readForgeObservations(path, now);
    if (before === null) throw new Error("unreadable");
    // With no record and no window, the comment would be someone else's, such as the owner's.
    expect(reviewCommentsOn(before, pullRequest)).toEqual([
      { at: "2026-12-01T10:05:00.000Z", authorAgentId: null, sharedAccount: true },
    ]);
    // A handler that started recording a call at 10:04 failed: its marker stays.
    await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:04:00.000Z",
      phase: "start",
    });
    const after = await readForgeObservations(path, now);
    if (after === null) throw new Error("unreadable");
    expect(reviewCommentsOn(after, pullRequest)).toEqual([
      { at: "2026-12-01T10:05:00.000Z", authorAgentId: null, unattributed: true },
    ]);
    // An end marker covers the two minutes before the call's end.
    const ended = await file();
    await recordForgeObservations(ended, [ownComment("2026-12-01T10:05:00.000Z")], now);
    await leaveForgeObservationMarker(ended, {
      occurredAt: "2026-12-01T10:06:00.000Z",
      phase: "end",
    });
    const endLog = await readForgeObservations(ended, now);
    if (endLog === null) throw new Error("unreadable");
    expect(reviewCommentsOn(endLog, pullRequest)).toEqual([
      { at: "2026-12-01T10:05:00.000Z", authorAgentId: null, unattributed: true },
    ]);
  });

  it("leaves nothing behind for a cleared marker", async () => {
    const path = await file();
    const marker = await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:09:00.000Z",
      phase: "start",
    });
    await clearForgeObservationMarker(marker);
    expect((await readForgeObservations(path, now))?.observations).toEqual([]);
  });

  it("takes back the window a write folded for a call whose handler then recorded it (pli_7af7d4b1)", async () => {
    const path = await file();
    const marker = { occurredAt: "2026-12-01T10:00:00.000Z", phase: "start" as const };
    // The host slept mid-call: another write folds this marker, and another handler's of that same
    // moment, into the log.
    await leaveForgeObservationMarker(path, marker);
    const left = await leaveForgeObservationMarker(path, marker);
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:09:55.000Z")], now);
    expect(await readdir(forgeObservationMarkersDirectory(path))).toEqual([]);
    const window = {
      anchor: null,
      event: "forge_call",
      agentId: null,
      source: "hook",
      occurredAt: "2026-12-01T10:00:00.000Z",
      endedAt: "2026-12-01T10:15:00.000Z",
      sessionUnknown: true,
    };
    const windows = async () =>
      ((await readForgeObservations(path, now))?.observations ?? []).filter(
        (record) => record.sessionUnknown === true,
      );
    expect(await windows()).toEqual([window, window]);
    // The handler wakes, records its call, and settles its marker: its window goes. The other
    // handler never settles, so its identical window stays.
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:00:00.000Z")], now);
    await settleForgeObservationMarker(path, left, marker, now);
    expect(await windows()).toEqual([window]);
    expect((await readForgeObservations(path, now))?.observations).toContainEqual(
      review(juno, "2026-12-01T10:00:00.000Z"),
    );
  });

  it("settles a marker no write folded by removing its file only", async () => {
    const path = await file();
    const fresh = { occurredAt: "2026-12-01T10:09:30.000Z", phase: "end" as const };
    const old = { occurredAt: "2026-12-01T10:00:00.000Z", phase: "start" as const };
    const freshFile = await leaveForgeObservationMarker(path, fresh);
    const oldFile = await leaveForgeObservationMarker(path, old);
    await settleForgeObservationMarker(path, freshFile, fresh, now);
    // Old enough to have been folded, but still a file: it goes under the lock, and no log is written.
    await settleForgeObservationMarker(path, oldFile, old, now);
    expect(await readdir(forgeObservationMarkersDirectory(path))).toEqual([]);
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("folds an abandoned marker into the file on the next write, and leaves a fresh one", async () => {
    const path = await file();
    await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:00:00.000Z",
      phase: "start",
    });
    // A handler still running: its marker is 10 seconds old.
    await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:09:50.000Z",
      phase: "start",
    });
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:09:55.000Z")], now);
    const stored = JSON.parse(await readFile(path, "utf8")) as {
      observations: ForgeObservation[];
    };
    expect(stored.observations).toEqual(
      expect.arrayContaining([
        {
          anchor: null,
          event: "forge_call",
          agentId: null,
          source: "hook",
          occurredAt: "2026-12-01T10:00:00.000Z",
          endedAt: "2026-12-01T10:15:00.000Z",
          sessionUnknown: true,
        },
      ]),
    );
    expect(stored.observations).toHaveLength(2);
    expect(await readdir(forgeObservationMarkersDirectory(path))).toHaveLength(1);
  });

  it("removes a marker older than the log's 7 days without folding it", async () => {
    const path = await file();
    await leaveForgeObservationMarker(path, {
      occurredAt: "2026-11-20T10:00:00.000Z",
      phase: "start",
    });
    expect((await readForgeObservations(path, now))?.observations).toEqual([]);
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:09:55.000Z")], now);
    expect((await readForgeObservations(path, now))?.observations).toEqual([
      review(juno, "2026-12-01T10:09:55.000Z"),
    ]);
    expect(await readdir(forgeObservationMarkersDirectory(path))).toEqual([]);
  });

  it("reads a marker that is not one as unreadable", async () => {
    const path = await file();
    const directory = forgeObservationMarkersDirectory(path);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "1-x.json"), JSON.stringify({ phase: "start" }), {
      mode: 0o600,
    });
    expect(await readForgeObservations(path, now)).toBeNull();
  });

  it("never misses a marker cleared while it is read: the record is in the log read next", async () => {
    const path = await file();
    const pullRequest = { repository: "kimjh96/lervo", number: 908 };
    const comment: ForgeObservation = {
      ...review(null, "2026-12-01T10:05:00.000Z"),
      source: "poll",
      forgeId: "PRR_holder",
      ownAccount: true,
    };
    await recordForgeObservations(path, [comment], now);
    const marker = await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:04:00.000Z",
      phase: "start",
    });
    // Between the reader's two reads, the holder's handler records its call and clears the marker.
    const log = await readForgeObservations(path, now, async () => {
      await recordForgeObservations(path, [review(juno, "2026-12-01T10:04:00.000Z")], now);
      await clearForgeObservationMarker(marker);
    });
    if (log === null) throw new Error("unreadable");
    // The comment is never someone else's: the record names its agent, beside the marker's window.
    expect(reviewCommentsOn(log, pullRequest)).not.toContainEqual(
      expect.objectContaining({ sharedAccount: true }),
    );
    // A marker folded into the log by another write between the reads is not lost either.
    const folded = await file();
    await recordForgeObservations(folded, [comment], now);
    await leaveForgeObservationMarker(folded, {
      occurredAt: "2026-12-01T10:04:00.000Z",
      phase: "start",
    });
    // A write folds the abandoned marker into the log and removes its file.
    const foldedLog = await readForgeObservations(folded, now, () =>
      keepForgeHookRecordsAfter(folded, null, now),
    );
    expect(await readdir(forgeObservationMarkersDirectory(folded))).toEqual([]);
    if (foldedLog === null) throw new Error("unreadable");
    expect(reviewCommentsOn(foldedLog, pullRequest)).toEqual([
      { at: "2026-12-01T10:05:00.000Z", authorAgentId: null, unattributed: true },
    ]);
  });

  it("recovers a marker that does not read as an unreadable log is, and folds the others", async () => {
    const path = await file();
    const directory = forgeObservationMarkersDirectory(path);
    await leaveForgeObservationMarker(path, {
      occurredAt: "2026-12-01T10:00:00.000Z",
      phase: "start",
    });
    await writeFile(join(directory, "1-bad.json"), JSON.stringify({ phase: "start" }), {
      mode: 0o600,
    });
    // Written an hour ago: any window it held has ended.
    const anHourAgo = new Date(now.getTime() - 60 * 60_000);
    await utimes(join(directory, "1-bad.json"), anHourAgo, anHourAgo);
    // Until a write recovers it, readers see the log as unreadable.
    expect(await readForgeObservations(path, now)).toBeNull();
    await keepForgeHookRecordsAfter(path, null, now);
    const stored = JSON.parse(await readFile(path, "utf8")) as {
      observations: ForgeObservation[];
    };
    expect(stored.observations).toHaveLength(1);
    // The bad marker went, and the watermark moved to now, as for a replaced log.
    expect(await readdir(directory)).toEqual([]);
    const recovered = await readForgeObservations(path, now);
    expect(recovered?.hookEvictedThrough).toBe(now.toISOString());
  });

  it("keeps a recent unreadable marker's possible window under the watermark (pli_f1277f70)", async () => {
    const path = await file();
    const directory = forgeObservationMarkersDirectory(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "1-bad.json"), "{", { mode: 0o600 });
    // Written two minutes ago, it may be a start whose call can post for 13 more minutes.
    const written = new Date(now.getTime() - 2 * 60_000);
    await utimes(join(directory, "1-bad.json"), written, written);
    await keepForgeHookRecordsAfter(path, null, now);
    expect(await readdir(directory)).toEqual([]);
    const recovered = await readForgeObservations(path, now);
    expect(recovered?.hookEvictedThrough).toBe(
      new Date(written.getTime() + 15 * 60_000).toISOString(),
    );
  });

  it("keeps the watermark of a marker that does not read when a folded one is settled", async () => {
    const path = await file();
    const directory = forgeObservationMarkersDirectory(path);
    const marker = { occurredAt: "2026-12-01T10:00:00.000Z", phase: "start" as const };
    const other = { occurredAt: "2026-12-01T10:01:00.000Z", phase: "start" as const };
    const slept = await leaveForgeObservationMarker(path, marker);
    await leaveForgeObservationMarker(path, other);
    const written = new Date(now.getTime() - 2 * 60_000);
    await writeFile(join(directory, "1-bad.json"), "{", { mode: 0o600 });
    await utimes(join(directory, "1-bad.json"), written, written);
    // One write folds both markers and recovers the one that does not read.
    await recordForgeObservations(path, [review(juno, "2026-12-01T10:00:00.000Z")], now);
    expect(await readdir(directory)).toEqual([]);
    const before = await readForgeObservations(path, now);
    expect(before?.observations.filter((record) => record.sessionUnknown === true)).toHaveLength(2);
    await settleForgeObservationMarker(path, slept, marker, now);
    const after = await readForgeObservations(path, now);
    // Only the settled marker's window went; the record, the other window, and the watermark stay.
    expect(after?.hookEvictedThrough).toBe(new Date(written.getTime() + 15 * 60_000).toISOString());
    expect(after?.observations).toContainEqual(review(juno, "2026-12-01T10:00:00.000Z"));
    expect(
      after?.observations.flatMap((record) =>
        record.sessionUnknown === true ? [record.occurredAt] : [],
      ),
    ).toEqual([other.occurredAt]);
  });

  it("never moves the watermark back when a later marker that does not read is older", async () => {
    const path = await file();
    const directory = forgeObservationMarkersDirectory(path);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const recent = new Date(now.getTime() - 2 * 60_000);
    await writeFile(join(directory, "1-bad.json"), "{", { mode: 0o600 });
    await utimes(join(directory, "1-bad.json"), recent, recent);
    await keepForgeHookRecordsAfter(path, null, now);
    const through = new Date(recent.getTime() + 15 * 60_000).toISOString();
    // A second marker that does not read, written an hour ago, recovered five minutes later.
    const later = new Date(now.getTime() + 5 * 60_000);
    const anHourAgo = new Date(now.getTime() - 60 * 60_000);
    await writeFile(join(directory, "2-bad.json"), "{", { mode: 0o600 });
    await utimes(join(directory, "2-bad.json"), anHourAgo, anHourAgo);
    await keepForgeHookRecordsAfter(path, null, later);
    expect(await readdir(directory)).toEqual([]);
    expect((await readForgeObservations(path, later))?.hookEvictedThrough).toBe(through);
  });
});
