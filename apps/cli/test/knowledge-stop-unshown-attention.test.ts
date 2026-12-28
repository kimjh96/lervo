import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EventEnvelope } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import { withPrivateFileLock } from "../src/private-file-lock.js";
import { readHealthEventHistory } from "../src/repository-health-events.js";

import {
  recordUnshownStops,
  reportUnshownStops,
  UNSHOWN_STOPS_PATH,
  unshownEndedStops,
} from "../src/knowledge-stop-unshown-attention.js";

const now = new Date("2026-10-30T00:00:00Z");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function stage(seq: number, at: string, obligationId: string, state = "attention_required") {
  return {
    type: "repository.knowledge.stage.recorded",
    seq,
    occurredAt: at,
    schemaVersion: 1,
    payload: { obligationId, state, failureCode: "knowledge_verification_failed" },
  } as unknown as EventEnvelope;
}

function turn(seq: number, at: string, schemaVersion: number, shown: boolean) {
  return {
    type: "terminal.context.prepared",
    seq,
    occurredAt: at,
    schemaVersion,
    payload: shown ? { convergenceStopShown: { since: null, reason: "x" } } : {},
  } as unknown as EventEnvelope;
}

/** Two obligations stopped over one overlapping window, 2026-10-28T00:00Z to 10-29T00:00Z. */
const stops = [
  stage(1, "2026-10-28T00:00:00Z", "one"),
  stage(2, "2026-10-28T06:00:00Z", "two"),
  stage(3, "2026-10-28T12:00:00Z", "one", "current"),
  stage(4, "2026-10-29T00:00:00Z", "two", "current"),
];

/** The history a read of a store holding `stored` yields. */
const read = (stored: EventEnvelope[]) =>
  readHealthEventHistory(
    { list: ({ afterSeq = 0 } = {}) => stored.filter((item) => item.seq > afterSeq) },
    now,
  );

/** The items a report over the record carries. */
const shownIn = (directory: string, at: Date, markShown: boolean) =>
  reportUnshownStops(directory, at, markShown, (items) => items);

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-unshown-stop-"));
  roots.push(directory);
  return directory;
}

describe("knowledge stops that ended unshown (ADR-0852 decision 7)", () => {
  it("raises one item naming the window of an ended stop no turn carried, and none on a second read", async () => {
    const history = read([...stops, turn(5, "2026-10-28T03:00:00Z", 27, false)]);
    const found = unshownEndedStops(history, now);
    expect(found).toEqual([
      { since: "2026-10-28T00:00:00.000Z", until: "2026-10-29T00:00:00.000Z" },
    ]);
    const directory = await root();
    await recordUnshownStops(directory, found, now);

    const first = await shownIn(directory, now, true);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      kind: "knowledge_stop_unshown",
      since: "2026-10-28T00:00:00.000Z",
      until: "2026-10-29T00:00:00.000Z",
      durationMilliseconds: 86_400_000,
      blocking: false,
      requiresUserAction: false,
    });
    expect(first[0]!.instruction).toContain(
      "from 2026-10-28T00:00:00.000Z to 2026-10-29T00:00:00.000Z",
    );

    // Marked reported: a second read shows none, and the next prefetch does not raise it again.
    expect(await shownIn(directory, now, true)).toEqual([]);
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    expect(await shownIn(directory, now, true)).toEqual([]);
  });

  it("leaves a window shown only to the background projection waiting for an owner-facing read", async () => {
    const history = read(stops);
    const directory = await root();
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    expect(await shownIn(directory, now, false)).toHaveLength(1);
    expect(await shownIn(directory, now, true)).toHaveLength(1);
    expect(await shownIn(directory, now, true)).toEqual([]);
  });

  it("raises none for a stop that was shown, is still open, or whose showing is unknown", () => {
    const shown = read([...stops, turn(5, "2026-10-28T03:00:00Z", 27, true)]);
    expect(unshownEndedStops(shown, now)).toEqual([]);
    // A turn below schema 27 before any shown one could not say whether it carried the line.
    const unknown = read([...stops, turn(5, "2026-10-28T03:00:00Z", 26, false)]);
    expect(unshownEndedStops(unknown, now)).toEqual([]);
    // Over a history with either part incomplete a window is unknown, never unshown.
    expect(unshownEndedStops({ ...read(stops), stagesComplete: false }, now)).toEqual([]);
    expect(unshownEndedStops({ ...read(stops), activityComplete: false }, now)).toEqual([]);
    // A window still open has not ended.
    expect(unshownEndedStops(read(stops.slice(0, 3)), now)).toEqual([]);
  });

  // Orin on #1623: the full read ended at the turn stored late and reported this shown stop to the owner.
  it("raises none for a shown stop when a turn dated before the window was stored after it", () => {
    const stored = [
      stage(1, "2026-10-22T01:00:00Z", "one"),
      turn(2, "2026-10-22T02:00:00Z", 27, true),
      turn(3, "2026-10-21T23:00:00Z", 27, false),
      turn(4, "2026-10-23T00:00:00Z", 27, false),
      stage(5, "2026-10-23T12:00:00Z", "one", "current"),
    ];
    const history = readHealthEventHistory(
      {
        list: ({ afterSeq = 0, types } = {}) =>
          stored.filter((item) => item.seq > afterSeq && types?.includes(item.type)),
        listNewestFirst: ({ types, beforeSeq = Number.MAX_SAFE_INTEGER }) =>
          stored.filter((item) => item.seq < beforeSeq && types.includes(item.type)).reverse(),
      },
      now,
    );
    expect(history.stops.closed).toHaveLength(1);
    expect(unshownEndedStops(history, now)).toEqual([]);
  });

  it("drops windows that ended more than seven days ago from the file", async () => {
    const history = read(stops);
    const directory = await root();
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    const later = new Date("2026-11-06T00:00:01Z");
    await recordUnshownStops(directory, [], later);
    expect(await shownIn(directory, later, true)).toEqual([]);
  });
});

describe("the record of unshown stops under concurrent and failed access", () => {
  const found = [{ since: "2026-10-28T00:00:00.000Z", until: "2026-10-29T00:00:00.000Z" }];

  it("shows a recorded window once when a prefetch and two owner reads overlap", async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const directory = await root();
      await recordUnshownStops(directory, found, now);
      const reads = await Promise.all([
        shownIn(directory, now, true),
        recordUnshownStops(directory, found, now).then(() => []),
        shownIn(directory, now, true),
      ]);
      const after = await shownIn(directory, now, true);
      expect([...reads.flat(), ...after].map((item) => item.kind)).toEqual([
        "knowledge_stop_unshown",
      ]);
    }
  });

  // Nari on #2641: a report that failed had already marked the window shown, so no one saw it.
  it("leaves a window waiting when the report fails, and passes the report's own error on", async () => {
    const directory = await root();
    await recordUnshownStops(directory, found, now);
    const failed = new Error("report_failed");
    for (const markShown of [true, false])
      await expect(
        reportUnshownStops(directory, now, markShown, () => {
          throw failed;
        }),
      ).rejects.toBe(failed);
    expect(await shownIn(directory, now, true)).toMatchObject([
      { kind: "knowledge_stop_unshown", since: found[0]!.since },
    ]);
    expect(await shownIn(directory, now, true)).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)(
    "shows a record the user cannot open as unknown, and the next prefetch replaces it",
    async () => {
      const directory = await root();
      await recordUnshownStops(directory, found, now);
      await chmod(join(directory, UNSHOWN_STOPS_PATH), 0o000);
      expect(await shownIn(directory, now, true)).toEqual([
        expect.objectContaining({
          kind: "knowledge_stop_unshown_unreadable",
          state: "observed",
          path: UNSHOWN_STOPS_PATH,
          reason: "file",
        }),
      ]);
      await recordUnshownStops(directory, found, now);
      expect(await shownIn(directory, now, true)).toMatchObject([
        { kind: "knowledge_stop_unshown", since: found[0]!.since },
      ]);
    },
  );

  // Orin on #1923 (L2): without the lock on the prefetch's side, an owner read's mark between its
  // read and its write was undone. The prefetch now waits for a lock another holder keeps.
  it("leaves the record alone while another holder keeps its lock", async () => {
    const directory = await root();
    const path = join(directory, UNSHOWN_STOPS_PATH);
    const later = { since: "2026-10-29T06:00:00.000Z", until: "2026-10-29T08:00:00.000Z" };
    await recordUnshownStops(directory, found, now);
    const before = await readFile(path, "utf8");
    let recording: Promise<void> | undefined;
    await withPrivateFileLock(path, async () => {
      recording = recordUnshownStops(directory, [...found, later], now);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await readFile(path, "utf8")).toBe(before);
    });
    await recording;
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
      windows: [found[0], later],
    });
  });

  // Orin on #1923 (E2): a lock that cannot be opened is no proof that nothing waits.
  it("shows a record whose lock cannot be opened as unknown, never as none", async () => {
    const directory = await root();
    await recordUnshownStops(directory, found, now);
    await rm(join(directory, `${UNSHOWN_STOPS_PATH}.lock`), { force: true });
    await mkdir(join(directory, `${UNSHOWN_STOPS_PATH}.lock`, "kept"), { recursive: true });
    expect(await shownIn(directory, now, true)).toMatchObject([
      { kind: "knowledge_stop_unshown_unreadable", reason: "file" },
    ]);
  });

  it("shows a record that is not schema 1 as unknown", async () => {
    const directory = await root();
    await recordUnshownStops(directory, found, now);
    await writeFile(join(directory, UNSHOWN_STOPS_PATH), '{"schemaVersion":2}');
    expect(await shownIn(directory, now, false)).toMatchObject([
      { kind: "knowledge_stop_unshown_unreadable", reason: "shape" },
    ]);
  });
});
