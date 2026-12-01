import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearRetiring,
  type MarkPlaces,
  markRetired,
  markRetiring,
  RETIRED_MARK_MS,
  sweepMarkOf,
  sweepMarks,
} from "../src/conversation-sweep-marks.js";

let directory = "";
let places: MarkPlaces;
const mark = {
  workspaceId: "wsp_a",
  path: "/wt/a",
  branch: "lervo/a-abcdef",
  head: "a".repeat(40),
  workstream: { copy: "/copies/wsp_a.json", contentHash: "sha256:1" },
};
const now = new Date("2026-12-02T12:00:00Z");

beforeEach(async () => {
  directory = await mkdtemp(resolve(tmpdir(), "lervo-sweep-marks-"));
  places = {
    marks: resolve(directory, "conversation-sweep-marks.json"),
    launchRecords: resolve(directory, "hosted-launches.json"),
  };
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("the sweep's marks", () => {
  it("marks a conversation retiring with what a restore needs, found by its workspace ID alone", async () => {
    expect(await markRetiring(places, mark, async () => true, now)).toBe(true);
    expect(await sweepMarkOf(places.marks, "wsp_a")).toEqual({
      ...mark,
      state: "retiring",
      at: now.toISOString(),
    });
    expect(await sweepMarkOf(places.marks, "wsp_other")).toBeNull();
  });

  it("marks nothing when the check under the lock finds the conversation in use", async () => {
    expect(await markRetiring(places, mark, async () => false, now)).toBe(false);
    expect(await sweepMarkOf(places.marks, "wsp_a")).toBeNull();
  });

  it("marks it retired once its worktree is gone, and forgets the mark after 30 days", async () => {
    await markRetiring(places, mark, async () => true, now);
    await markRetired(places, "wsp_a", now);
    expect(await sweepMarkOf(places.marks, "wsp_a")).toMatchObject({ state: "retired" });
    const later = new Date(now.getTime() + RETIRED_MARK_MS);
    expect(await sweepMarks(places.marks, later)).toEqual([]);
  });

  it("clears a retiring mark whose worktree stayed whole, but never a retired one", async () => {
    await markRetiring(places, mark, async () => true, now);
    await clearRetiring(places, "wsp_a", now);
    expect(await sweepMarkOf(places.marks, "wsp_a")).toBeNull();
    await markRetiring(places, mark, async () => true, now);
    await markRetired(places, "wsp_a", now);
    await clearRetiring(places, "wsp_a", now);
    expect(await sweepMarkOf(places.marks, "wsp_a")).toMatchObject({ state: "retired" });
  });
});
