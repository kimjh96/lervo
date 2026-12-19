import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { EventEnvelope } from "@lervo/schemas";
import { afterEach, describe, expect, it } from "vitest";

import {
  readUnshownStopAttention,
  recordUnshownStops,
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

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-unshown-stop-"));
  roots.push(directory);
  return directory;
}

describe("knowledge stops that ended unshown (ADR-0852 decision 7)", () => {
  it("raises one item naming the window of an ended stop no turn carried, and none on a second read", async () => {
    const history = {
      complete: true,
      events: [...stops, turn(5, "2026-10-28T03:00:00Z", 27, false)],
    };
    const found = unshownEndedStops(history, now);
    expect(found).toEqual([
      { since: "2026-10-28T00:00:00.000Z", until: "2026-10-29T00:00:00.000Z" },
    ]);
    const directory = await root();
    await recordUnshownStops(directory, found, now);

    const first = await readUnshownStopAttention(directory, now, true);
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
    expect(await readUnshownStopAttention(directory, now, true)).toEqual([]);
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    expect(await readUnshownStopAttention(directory, now, true)).toEqual([]);
  });

  it("leaves a window shown only to the background projection waiting for an owner-facing read", async () => {
    const history = { complete: true, events: stops };
    const directory = await root();
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    expect(await readUnshownStopAttention(directory, now, false)).toHaveLength(1);
    expect(await readUnshownStopAttention(directory, now, true)).toHaveLength(1);
    expect(await readUnshownStopAttention(directory, now, true)).toEqual([]);
  });

  it("raises none for a stop that was shown, is still open, or whose showing is unknown", () => {
    const shown = { complete: true, events: [...stops, turn(5, "2026-10-28T03:00:00Z", 27, true)] };
    expect(unshownEndedStops(shown, now)).toEqual([]);
    // A turn below schema 27 before any shown one could not say whether it carried the line.
    const unknown = {
      complete: true,
      events: [...stops, turn(5, "2026-10-28T03:00:00Z", 26, false)],
    };
    expect(unshownEndedStops(unknown, now)).toEqual([]);
    // Over an incomplete history a window is unknown, never unshown.
    expect(unshownEndedStops({ complete: false, events: stops }, now)).toEqual([]);
    // A window still open has not ended.
    expect(unshownEndedStops({ complete: true, events: stops.slice(0, 3) }, now)).toEqual([]);
  });

  it("drops windows that ended more than seven days ago from the file", async () => {
    const history = { complete: true, events: stops };
    const directory = await root();
    await recordUnshownStops(directory, unshownEndedStops(history, now), now);
    const later = new Date("2026-11-06T00:00:01Z");
    await recordUnshownStops(directory, [], later);
    expect(await readUnshownStopAttention(directory, later, true)).toEqual([]);
  });
});

describe("the record of unshown stops under concurrent and failed access", () => {
  const found = [{ since: "2026-10-28T00:00:00.000Z", until: "2026-10-29T00:00:00.000Z" }];

  it("shows a recorded window once when a prefetch and two owner reads overlap", async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const directory = await root();
      await recordUnshownStops(directory, found, now);
      const reads = await Promise.all([
        readUnshownStopAttention(directory, now, true),
        recordUnshownStops(directory, found, now).then(() => []),
        readUnshownStopAttention(directory, now, true),
      ]);
      const after = await readUnshownStopAttention(directory, now, true);
      expect([...reads.flat(), ...after].map((item) => item.kind)).toEqual([
        "knowledge_stop_unshown",
      ]);
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    "shows a record the user cannot open as unknown, and the next prefetch replaces it",
    async () => {
      const directory = await root();
      await recordUnshownStops(directory, found, now);
      await chmod(join(directory, UNSHOWN_STOPS_PATH), 0o000);
      expect(await readUnshownStopAttention(directory, now, true)).toEqual([
        expect.objectContaining({
          kind: "knowledge_stop_unshown_unreadable",
          state: "observed",
          path: UNSHOWN_STOPS_PATH,
          reason: "file",
        }),
      ]);
      await recordUnshownStops(directory, found, now);
      expect(await readUnshownStopAttention(directory, now, true)).toMatchObject([
        { kind: "knowledge_stop_unshown", since: found[0]!.since },
      ]);
    },
  );

  it("shows a record that is not schema 1 as unknown", async () => {
    const directory = await root();
    await recordUnshownStops(directory, found, now);
    await writeFile(join(directory, UNSHOWN_STOPS_PATH), '{"schemaVersion":2}');
    expect(await readUnshownStopAttention(directory, now, false)).toMatchObject([
      { kind: "knowledge_stop_unshown_unreadable", reason: "shape" },
    ]);
  });
});
