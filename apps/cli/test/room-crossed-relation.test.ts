import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { HostedLaunchRecord } from "../src/hosted-launch-records.js";
import {
  crossedRelation,
  crossedRelations,
  readCrossedRelations,
} from "../src/room-crossed-relation.js";

const record = (
  workspaceId: string,
  extra: Partial<HostedLaunchRecord> = {},
): HostedLaunchRecord => ({
  schemaVersion: 1,
  workspaceId,
  sessionId: `session-${workspaceId}`,
  provider: "claude",
  projectId: "prj_one",
  branch: `lervo/${workspaceId}`,
  conversationMode: "native",
  argumentDigest: "a",
  settingsDigest: null,
  mcpConfigDigest: null,
  preparedAt: "2026-12-08T00:00:00.000Z",
  ...extra,
});

// wsp_room started wsp_sub; wsp_peer stands beside wsp_room; wsp_member is a member's workspace
// in wsp_sub, and wsp_reader an agent that joined wsp_room to read.
const records = [
  record("wsp_room"),
  record("wsp_peer"),
  record("wsp_sub", { parent: "wsp_room", startedBy: "agt_yuna" }),
  record("wsp_member", { room: "wsp_sub", agentId: "agt_juno" }),
  record("wsp_room", { access: "read", parent: "wsp_peer", agentId: "agt_reader" }),
];

describe("how a crossed turn's conversation relates to the one that shows it (ADR-0763)", () => {
  it("names a parent and a sub-conversation, and nothing for any other", () => {
    const room = { workspaceId: "wsp_room" };
    const sub = { workspaceId: "wsp_sub", parent: { workspaceId: "wsp_room" } };
    expect(crossedRelation(sub, room)).toBe("parent");
    expect(crossedRelation(room, sub)).toBe("sub");
    expect(crossedRelation(room, { workspaceId: "wsp_peer" })).toBeUndefined();
    expect(crossedRelation(sub, sub)).toBeUndefined();
    // Two sub-conversations of the same conversation are peers.
    const other = { workspaceId: "wsp_other", parent: { workspaceId: "wsp_room" } };
    expect(crossedRelation(sub, other)).toBeUndefined();
  });

  it("reads the links from the launch records, a member's workspace as its conversation", () => {
    const inRoom = crossedRelations(records, "wsp_room");
    expect(inRoom("wsp_sub")).toBe("sub");
    expect(inRoom("wsp_member")).toBe("sub");
    // A reader's record names no link of the conversation it joined.
    expect(inRoom("wsp_peer")).toBeUndefined();
    expect(inRoom("wsp_room")).toBeUndefined();
    expect(inRoom("wsp_unknown")).toBeUndefined();
    expect(crossedRelations(records, "wsp_sub")("wsp_room")).toBe("parent");
    // The member's own workspace receives as the sub-conversation it takes part in.
    expect(crossedRelations(records, "wsp_member")("wsp_room")).toBe("parent");
    expect(crossedRelations(records, "wsp_member")("wsp_sub")).toBeUndefined();
    expect(crossedRelations(records, "wsp_peer")("wsp_sub")).toBeUndefined();
  });

  describe("from the host's file", () => {
    let directory: string | undefined;
    afterEach(async () => {
      if (directory !== undefined) await rm(directory, { recursive: true, force: true });
      directory = undefined;
    });

    it("reads the same links, and names none when the file cannot be read", async () => {
      directory = await mkdtemp(join(tmpdir(), "lervo-crossed-"));
      const path = join(directory, "hosted-launches.json");
      await writeFile(path, JSON.stringify({ records }), { mode: 0o600 });
      expect((await readCrossedRelations("wsp_sub", path))("wsp_room")).toBe("parent");
      const missing = await readCrossedRelations("wsp_sub", join(directory, "missing.json"));
      expect(missing("wsp_room")).toBeUndefined();
    });
  });
});
