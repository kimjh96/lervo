import { describe, expect, it } from "vitest";

import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import {
  UNUSED_PLACE_REST_MS,
  unusedPlaces,
  type PlacesReading,
} from "../src/unused-agent-places.js";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const LONG_AGO = "2026-12-01T00:00:00.000Z";
const JUST_NOW = new Date(NOW.getTime() - UNUSED_PLACE_REST_MS + 1).toISOString();

const record = (
  workspaceId: string,
  over: Partial<HostedLaunchRecord> = {},
): HostedLaunchRecord => ({
  schemaVersion: 1,
  workspaceId,
  sessionId: `session-${workspaceId}`,
  provider: "claude",
  projectId: "prj_1",
  branch: `lervo/${workspaceId}`,
  conversationMode: "native",
  argumentDigest: "sha256:x",
  settingsDigest: null,
  mcpConfigDigest: null,
  preparedAt: LONG_AGO,
  ...over,
});

const lead = record("room", { agentId: "agt_lead" });
const member = (workspaceId: string, over: Partial<HostedLaunchRecord> = {}) =>
  record(workspaceId, { agentId: "agt_noel", room: "room", ...over });

const path = (workspaceId: string) => `/w/${workspaceId}`;

/** A reading in which each record's worktree stands, but those of `gone`. */
function reading(
  records: HostedLaunchRecord[],
  over: Partial<PlacesReading> & { gone?: string[] } = {},
): PlacesReading {
  const { gone = [], ...rest } = over;
  const stands = records.filter(({ workspaceId }) => !gone.includes(workspaceId));
  return {
    projectId: "prj_1",
    records,
    recordsSince: null,
    evicted: new Set(),
    checkouts: [],
    worktreeOf: new Map(stands.map(({ branch, workspaceId }) => [branch, path(workspaceId)])),
    made: new Map(stands.map(({ branch, workspaceId }) => [path(workspaceId), branch])),
    holdsWork: () => false,
    now: NOW,
    ...rest,
  };
}

const closes = (read: PlacesReading) => unusedPlaces(read).unused.map(({ worktree }) => worktree);

describe("a member's place its agent left (ADR-0869)", () => {
  it("is unused once the agent works in a newer one of the same conversation", () => {
    expect(unusedPlaces(reading([lead, member("old"), member("new")]))).toEqual({
      unused: [
        {
          place: { workspaceId: "old", projectId: "prj_1", branch: "lervo/old", room: "room" },
          worktree: "/w/old",
        },
      ],
      unowned: [],
    });
  });

  it("is the one worked in last, whichever was made first", () => {
    const again = member("old", { sessionId: "session-again" });
    expect(closes(reading([lead, member("old"), member("new"), again]))).toEqual(["/w/new"]);
  });

  it("is not another agent's, another conversation's, or the lead's", () => {
    const records = [
      lead,
      member("noel"),
      member("sena", { agentId: "agt_sena" }),
      record("other", { agentId: "agt_lead" }),
      member("elsewhere", { room: "other" }),
    ];
    expect(closes(reading(records))).toEqual([]);
  });

  it("stays while the newer one has no worktree, retired, or shares its worktree", () => {
    const pair = [lead, member("old"), member("new")];
    expect(closes(reading(pair, { gone: ["new"] }))).toEqual([]);
    expect(closes(reading([lead, member("old"), member("new", { retiredAt: LONG_AGO })]))).toEqual(
      [],
    );
    const shared = new Map([
      ["lervo/old", "/w/one"],
      ["lervo/new", "/w/one"],
    ]);
    expect(closes(reading(pair, { worktreeOf: shared }))).toEqual([]);
  });

  it("is never a folder Lervo did not make for it, though that has its branch checked out", () => {
    const pair = [lead, member("old"), member("new")];
    const worktreeOf = new Map([
      ["lervo/old", "/home/owner-review"],
      ["lervo/new", "/w/new"],
    ]);
    const made = new Map([["/w/new", "lervo/new"]]);
    expect(closes(reading(pair, { worktreeOf, made }))).toEqual([]);
  });

  it("stays when it was prepared within the rest, or its conversation closed or is not known", () => {
    expect(closes(reading([lead, member("old", { preparedAt: JUST_NOW }), member("new")]))).toEqual(
      [],
    );
    const closed = record("room", { agentId: "agt_lead", retiredAt: LONG_AGO });
    expect(closes(reading([closed, member("old"), member("new")]))).toEqual([]);
    expect(closes(reading([member("old"), member("new")]))).toEqual([]);
  });
});

describe("a worktree no launch record names (ADR-0869)", () => {
  const made = new Map([["/w/lost", "lervo/lost"]]);
  const checkouts = [
    { conversationId: "lost", path: "/w/lost", updatedAt: LONG_AGO, startedAt: LONG_AGO },
  ];

  it("is unused when its coordination record says whose it was", () => {
    expect(unusedPlaces(reading([lead], { made, checkouts }))).toEqual({
      unused: [
        {
          place: { workspaceId: "lost", projectId: "prj_1", branch: "lervo/lost" },
          worktree: "/w/lost",
        },
      ],
      unowned: [],
    });
  });

  it("stays while anything still names its conversation, or it changed within the rest", () => {
    const stays = (over: Partial<PlacesReading>, records = [lead]) =>
      expect(unusedPlaces(reading(records, { made, checkouts, ...over }))).toEqual({
        unused: [],
        unowned: [],
      });
    stays({ holdsWork: (conversationId) => conversationId === "lost" });
    stays({ evicted: new Set(["lost"]) });
    stays({}, [lead, member("someone", { room: "lost" })]);
    stays({}, [lead, record("child", { parent: "lost" })]);
    stays({ checkouts: [...checkouts, { ...checkouts[0]!, updatedAt: JUST_NOW }] });
  });

  it("is only counted when it began before the records did, however lately it changed", () => {
    const recordsSince = "2026-12-01T00:00:00.001Z";
    const later = { ...checkouts[0]!, updatedAt: "2026-12-10T00:00:00.000Z" };
    expect(unusedPlaces(reading([lead], { made, checkouts: [later], recordsSince }))).toEqual({
      unused: [],
      unowned: ["/w/lost"],
    });
    const after = { ...later, startedAt: recordsSince };
    expect(closes(reading([lead], { made, checkouts: [after], recordsSince }))).toEqual([
      "/w/lost",
    ]);
  });

  it("is only counted when any session in it began before the records did", () => {
    const recordsSince = "2026-12-01T00:00:00.001Z";
    const before = checkouts[0]!;
    const after = { ...before, startedAt: recordsSince };
    const counted = { unused: [], unowned: ["/w/lost"] };
    for (const both of [
      [before, after],
      [after, before],
    ])
      expect(unusedPlaces(reading([lead], { made, checkouts: both, recordsSince }))).toEqual(
        counted,
      );
  });

  it("is only counted when nothing, or more than one conversation, says whose it was", () => {
    const counted = { unused: [], unowned: ["/w/lost"] };
    expect(unusedPlaces(reading([lead], { made }))).toEqual(counted);
    const two = [...checkouts, { ...checkouts[0]!, conversationId: "second" }];
    expect(unusedPlaces(reading([lead], { made, checkouts: two }))).toEqual(counted);
  });
});
