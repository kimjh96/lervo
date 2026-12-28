import type { AgentSummary, SentImage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { mentionablesOf } from "../src/features/conversation/model/mentionables";
import { routeFirstTurn } from "../src/features/conversation/model/room-first-turn";
import type { HandingOver } from "../src/features/conversation/model/reply-sending";
import type { RoomMembers } from "../src/features/conversation/model/room-members";
import { routeTurn } from "../src/features/conversation/model/room-routing";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { type ApplicationCommands, RequestFailure, type SessionHost } from "../src/ports";
import { lentImages, noImages, storedDrafts } from "./stored-drafts";

/**
 * A core whose `room.route` answers `agents`, or fails with `failing`: every time, or only until
 * a `workspace.list` with `recovers`, as a resident process does that the list starts again.
 */
function core(answer: { agents?: string[]; failing?: string; recovers?: boolean }) {
  const calls: { command: string; input: Record<string, unknown> | undefined }[] = [];
  let failing = answer.failing;
  const commands = {
    async run(command: string, input?: Record<string, unknown>) {
      calls.push({ command, input });
      if (command === "workspace.list") {
        if (answer.recovers === true) failing = undefined;
        return { workspaces: [] };
      }
      if (command === "room.route") {
        if (failing !== undefined) throw new RequestFailure(failing);
        return { agents: answer.agents ?? [] };
      }
      return { sessionId: `ses_${String(input?.agentId)}` };
    },
  };
  return { commands: commands as unknown as ApplicationCommands, calls };
}

/**
 * A session host that takes a turn only for the sessions in `running`; any other fails with
 * `failing`, `session_not_found` unless named.
 */
function host(running: readonly string[], failing = "session_not_found") {
  const sent: string[] = [];
  const images: unknown[] = [];
  const fake = {
    async request(message: { kind: string; sessionId: string; images?: unknown }) {
      if (!running.includes(message.sessionId)) throw new RequestFailure(failing);
      sent.push(message.sessionId);
      images.push(message.images);
      return {};
    },
  };
  return { host: fake as unknown as SessionHost, sent, images };
}

/** A room whose joined agents run the given sessions. */
function room(sessions: Record<string, string>) {
  const followed: { agentId: string; sessionId: string }[] = [];
  const fake = {
    sessionOf: (agentId: string) => sessions[agentId],
    follow: (members: typeof followed) => followed.push(...members),
  };
  return { room: fake as unknown as RoomMembers, followed };
}

const route = (input: {
  host: SessionHost;
  commands: ApplicationCommands;
  room: RoomMembers | null;
  text?: string;
  handing?: HandingOver;
  images?: readonly SentImage[];
  joinTakesImages?: boolean;
}) =>
  routeTurn({
    text: "@Arin look",
    images: [],
    joinTakesImages: true,
    handing: hearing().handing,
    ...input,
    workspaceId: "wsp_1",
    leadAgentId: "agt_lead",
  });

/** Hears whom a turn goes to and who took it, when the agents in `has` have it already. */
function hearing(has: readonly string[] = []) {
  const heard: { to: readonly string[]; took: string[] } = { to: [], took: [] };
  const handing: HandingOver = {
    has,
    to: (agentIds) => void (heard.to = agentIds),
    took: (agentId) => void heard.took.push(agentId),
  };
  return { handing, heard };
}

afterEach(() => useRoomStore.setState({ unrouted: {} }));

describe("routing the owner's turn to the agents it mentions", () => {
  it("says whom the turn goes to and who took it, up to the agent that failed", async () => {
    const { host: fakeHost } = host(["ses_a"], "application_timeout");
    const { commands } = core({ agents: ["agt_a", "agt_b", "agt_lead"] });
    const { room: fakeRoom } = room({ agt_a: "ses_a", agt_b: "ses_b" });
    const { handing, heard } = hearing();
    const sending = route({ host: fakeHost, commands, room: fakeRoom, handing });
    await expect(sending).rejects.toThrow("application_timeout");
    expect(heard).toEqual({ to: ["agt_a", "agt_b", "agt_lead"], took: ["agt_a"] });
  });

  it("passes over an agent that has the turn, and goes to the lead when it is named", async () => {
    const { host: fakeHost, sent } = host(["ses_a", "ses_b"]);
    const { commands } = core({ agents: ["agt_a", "agt_b", "agt_lead"] });
    const { room: fakeRoom } = room({ agt_a: "ses_a", agt_b: "ses_b" });
    const { handing } = hearing(["agt_a"]);
    expect(await route({ host: fakeHost, commands, room: fakeRoom, handing })).toBeNull();
    expect(sent).toEqual(["ses_b"]);
  });

  it("fails a turn some agents have when it cannot be routed, and spares the lead", async () => {
    const { commands } = core({ failing: "application_timeout" });
    const { handing } = hearing(["agt_a"]);
    const sending = route({ host: host([]).host, commands, room: null, handing });
    await expect(sending).rejects.toThrow("application_timeout");
    expect(useRoomStore.getState().unrouted).toEqual({});
  });

  it("sends a turn without a mention to the lead, and waits for no answer of the core's", async () => {
    const { commands, calls } = core({ failing: "application_timeout" });
    const { room: fakeRoom } = room({});
    const routed = await route({ host: host([]).host, commands, room: fakeRoom, text: "go on" });
    expect(routed).toBeNull();
    expect(calls).toEqual([]);
    expect(useRoomStore.getState().unrouted).toEqual({});
  });

  it("gives a mentioned agent's running session the turn, and not the lead", async () => {
    const { commands } = core({ agents: ["agt_arin"] });
    const session = host(["ses_arin"]);
    const members = room({ agt_arin: "ses_arin" });
    // It names who took the turn, so the line holds the sent reply until that agent works.
    await expect(route({ host: session.host, commands, room: members.room })).resolves.toEqual([
      "agt_arin",
    ]);
    expect(session.sent).toEqual(["ses_arin"]);
    expect(members.followed).toEqual([]);
  });

  it("joins an agent whose session does not run, with the turn as its instruction", async () => {
    const { commands, calls } = core({ agents: ["agt_arin"] });
    const members = room({ agt_arin: "ses_stopped" });
    await expect(
      route({ host: host([]).host, commands, room: members.room }),
    ).resolves.not.toBeNull();
    expect(calls.at(-1)).toEqual({
      command: "room.join",
      input: { workspaceId: "wsp_1", agentId: "agt_arin", instruction: "@Arin look" },
    });
    expect(members.followed).toEqual([{ agentId: "agt_arin", sessionId: "ses_agt_arin" }]);
  });

  it("joins again an agent whose session ended, which takes the turn once", async () => {
    for (const failing of ["session_ended", "session_not_found"]) {
      const { commands, calls } = core({ agents: ["agt_arin"] });
      const members = room({ agt_arin: "ses_ended" });
      const session = host([], failing);
      await expect(
        route({ host: session.host, commands, room: members.room }),
      ).resolves.not.toBeNull();
      expect(calls.filter(({ command }) => command === "room.join")).toHaveLength(1);
    }
  });

  it("joins no agent again when nobody can tell whether its session took the turn", async () => {
    const { commands, calls } = core({ agents: ["agt_arin"] });
    const members = room({ agt_arin: "ses_arin_slow" });
    const session = host([], "application_timeout");
    await expect(route({ host: session.host, commands, room: members.room })).rejects.toEqual(
      new RequestFailure("application_timeout"),
    );
    expect(calls.filter(({ command }) => command === "room.join")).toEqual([]);
  });

  it("keeps the lead's turn when the lead is mentioned too, or no one is", async () => {
    const both = core({ agents: ["agt_lead", "agt_arin"] });
    const members = room({ agt_arin: "ses_arin" });
    await expect(
      route({ host: host(["ses_arin"]).host, commands: both.commands, room: members.room }),
    ).resolves.toBeNull();
    await expect(
      route({ host: host([]).host, commands: core({ agents: [] }).commands, room: null }),
    ).resolves.toBeNull();
  });

  it("gives the lead the turn and keeps the core's code when routing fails, until a turn routes", async () => {
    const failing = core({ failing: "application_unavailable" });
    await expect(
      route({ host: host([]).host, commands: failing.commands, room: null }),
    ).resolves.toBeNull();
    expect(useRoomStore.getState().unrouted).toEqual({ wsp_1: "application_unavailable" });
    // The check was asked again after a workspace list before the lead got the turn.
    expect(failing.calls.map((call) => call.command)).toEqual([
      "room.route",
      "workspace.list",
      "room.route",
    ]);
    await expect(
      route({ host: host([]).host, commands: core({ agents: [] }).commands, room: null }),
    ).resolves.toBeNull();
    expect(useRoomStore.getState().unrouted).toEqual({});
  });

  it("asks again after a workspace list when the core was unavailable, and routes the turn", async () => {
    const { commands, calls } = core({
      agents: ["agt_arin"],
      failing: "application_unavailable",
      recovers: true,
    });
    const session = host(["ses_arin"]);
    const members = room({ agt_arin: "ses_arin" });
    await expect(
      route({ host: session.host, commands, room: members.room }),
    ).resolves.not.toBeNull();
    expect(calls.map((call) => call.command)).toEqual([
      "room.route",
      "workspace.list",
      "room.route",
    ]);
    expect(session.sent).toEqual(["ses_arin"]);
    expect(useRoomStore.getState().unrouted).toEqual({});
  });

  it("does not ask again for a failure that asking again cannot change", async () => {
    const { commands, calls } = core({ agents: ["agt_arin"], failing: "application_failed" });
    await expect(route({ host: host([]).host, commands, room: null })).resolves.toBeNull();
    expect(calls.map((call) => call.command)).toEqual(["room.route"]);
    expect(useRoomStore.getState().unrouted).toEqual({ wsp_1: "application_failed" });
  });
});

const PICTURE: SentImage = { mediaType: "image/png", data: "iVBO" };

describe("the images of a turn that mentions agents", () => {
  it("go to a running agent and to one that joins", async () => {
    const { commands, calls } = core({ agents: ["agt_arin", "agt_iris", "agt_lead"] });
    const session = host(["ses_arin"]);
    const members = room({ agt_arin: "ses_arin" });
    const images = [PICTURE];
    // The lead takes the turn with its images last, from the caller.
    expect(await route({ host: session.host, commands, room: members.room, images })).toBeNull();
    expect(session.images).toEqual([[PICTURE]]);
    expect(calls.at(-1)?.input).toMatchObject({ agentId: "agt_iris", images: [PICTURE] });
  });

  it("hold the whole turn back when an agent must join through a host that drops them", async () => {
    const { commands, calls } = core({ agents: ["agt_arin", "agt_iris"] });
    const session = host(["ses_arin"]);
    const members = room({ agt_arin: "ses_arin" });
    const { handing, heard } = hearing();
    const input = { host: session.host, commands, room: members.room, handing };
    await expect(route({ ...input, images: [PICTURE], joinTakesImages: false })).rejects.toEqual(
      new RequestFailure("join_images_unsupported"),
    );
    // Nobody has it, so it comes back to the card whole.
    expect([session.sent, heard]).toEqual([[], { to: [], took: [] }]);
    expect(calls.map(({ command }) => command)).toEqual(["room.route"]);
    // Without images, the same turn goes to both.
    expect(await route({ ...input, joinTakesImages: false })).toEqual(["agt_arin", "agt_iris"]);
  });

  it("go again to the others when an agent that has the turn no longer runs", async () => {
    const { commands, calls } = core({ agents: ["agt_arin", "agt_iris"] });
    const session = host(["ses_iris"]);
    // Arin took the turn and ended: nothing joins, so no join can drop the images.
    const { room: members } = room({ agt_iris: "ses_iris" });
    const { handing } = hearing(["agt_arin"]);
    const input = { host: session.host, commands, room: members, handing, images: [PICTURE] };
    expect(await route({ ...input, joinTakesImages: false })).toEqual(["agt_arin", "agt_iris"]);
    expect(session.images).toEqual([[PICTURE]]);
    expect(calls.map(({ command }) => command)).toEqual(["room.route"]);
  });

  it("go to running agents through a host that would drop them from a join", async () => {
    const { commands } = core({ agents: ["agt_arin"] });
    const session = host(["ses_arin"]);
    const { room: members } = room({ agt_arin: "ses_arin" });
    const input = { host: session.host, commands, room: members, images: [PICTURE] };
    expect(await route({ ...input, joinTakesImages: false })).toEqual(["agt_arin"]);
    expect(session.images).toEqual([[PICTURE]]);
  });

  it("are never dropped for an agent whose session ended as the turn went out", async () => {
    const { commands, calls } = core({ agents: ["agt_arin"] });
    const { room: members } = room({ agt_arin: "ses_ended" });
    const session = host([], "session_ended");
    const input = { host: session.host, commands, room: members, images: [PICTURE] };
    await expect(route({ ...input, joinTakesImages: false })).rejects.toEqual(
      new RequestFailure("join_images_unsupported"),
    );
    expect(calls.map(({ command }) => command)).toEqual(["room.route"]);
  });

  it("go with a new conversation's first turn to each agent it mentions", async () => {
    const { commands, calls } = core({ agents: ["agt_lead", "agt_arin"] });
    const text = "@Arin look";
    const lead = { workspaceId: "wsp_1", leadAgentId: "agt_lead" };
    const drafts = storedDrafts();
    const images = [PICTURE];
    const taken = vi.fn();
    const lent = lentImages(drafts, images);
    await routeFirstTurn({ commands, drafts, ...lead, text, images, lent, taken });
    expect(taken).toHaveBeenCalledOnce();
    expect(calls.at(-1)?.input).toEqual({
      workspaceId: "wsp_1",
      agentId: "agt_arin",
      instruction: text,
      images: [PICTURE],
    });
  });
});

const agent = (agentId: string, origin: "team" | "lervo" = "team") =>
  ({ agentId, displayName: agentId, roleName: "Developer", origin }) as unknown as AgentSummary;

describe("the agents the reply card's @ offers", () => {
  it("offers the conversation's agents first, then the rest of the team, never Lervo's own", () => {
    const offered = mentionablesOf(
      [agent("agt_a"), agent("agt_b"), agent("agt_steward", "lervo"), agent("agt_c")],
      ["agt_c", "agt_steward"],
    );
    expect(offered.map((item) => [item.agentId, item.participant])).toEqual([
      ["agt_c", true],
      ["agt_a", false],
      ["agt_b", false],
    ]);
  });
});

describe("routing a new conversation's first turn (ADR-0661)", () => {
  it("joins each mentioned agent but the lead, whose session starts from the turn", async () => {
    const { commands, calls } = core({ agents: ["agt_lead", "agt_arin", "agt_iris"] });
    await routeFirstTurn({
      commands,
      drafts: storedDrafts(),
      workspaceId: "wsp_1",
      leadAgentId: "agt_lead",
      images: [],
      lent: noImages,
      taken: () => undefined,
      text: "@Arin and @Iris, split this",
    });
    expect(calls.filter((call) => call.command === "room.join").map((call) => call.input)).toEqual([
      { workspaceId: "wsp_1", agentId: "agt_arin", instruction: "@Arin and @Iris, split this" },
      { workspaceId: "wsp_1", agentId: "agt_iris", instruction: "@Arin and @Iris, split this" },
    ]);
  });

  it("keeps the core's code when it cannot route, and joins no one", async () => {
    const { commands, calls } = core({ failing: "command_unsupported" });
    await routeFirstTurn({
      commands,
      drafts: storedDrafts(),
      workspaceId: "wsp_1",
      leadAgentId: "agt_lead",
      images: [],
      lent: noImages,
      taken: () => undefined,
      text: "@Arin",
    });
    expect(useRoomStore.getState().unrouted).toEqual({ wsp_1: "command_unsupported" });
    expect(calls.some((call) => call.command === "room.join")).toBe(false);
  });

  it("asks again after a workspace list when the core was unavailable, and joins the agent", async () => {
    const { commands, calls } = core({
      agents: ["agt_lead", "agt_arin"],
      failing: "application_unavailable",
      recovers: true,
    });
    await routeFirstTurn({
      commands,
      drafts: storedDrafts(),
      workspaceId: "wsp_1",
      leadAgentId: "agt_lead",
      images: [],
      lent: noImages,
      taken: () => undefined,
      text: "@Arin",
    });
    expect(calls.map((call) => call.command)).toEqual([
      "room.route",
      "workspace.list",
      "room.route",
      "room.join",
    ]);
    expect(useRoomStore.getState().unrouted).toEqual({});
  });
});
