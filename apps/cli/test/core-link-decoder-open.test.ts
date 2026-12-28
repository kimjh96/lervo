import type { HostedDecodedEvent, HostedStreamDecoder } from "@lervo/adapter-contract";
import { ANSWER_HELD } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import { type CoreLinkHandlers, CoreLinkServer } from "../src/core-link-server.js";
import { DECODER_ROOM_WAIT_MS } from "../src/core-link-wait.js";
import { listHostedProviders } from "../src/hosted-session-adapters.js";
import type { RoomContext } from "../src/room-delivery.js";

const workspaceId = "wsp_0123456789abcdef01234567";
const elioSession = "3f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f";
const context: RoomContext = {
  workspaceId,
  projectId: "prj_0123456789abcdef",
  agentId: "agt_elio",
  team: [
    { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
    { agentId: "agt_arin", displayName: "Arin", roleName: "Researcher" },
  ],
  sessions: new Map([["agt_elio", elioSession]]),
};

/** A decoder whose output is the events its Base64 data names, so a test writes a turn's end. */
const decoder = (): HostedStreamDecoder => ({
  send: () => ({ input: new Uint8Array(), events: [] }),
  output: (bytes) => JSON.parse(Buffer.from(bytes).toString("utf8")) as HostedDecodedEvent[],
});

const turn = Buffer.from(
  JSON.stringify([
    { kind: "item", content: { kind: "agent_message", text: "@Arin is it in seconds?" } },
    { kind: "status", event: "turn_finished" },
  ]),
).toString("base64");

const missing = () => Promise.reject(new CommandFailure("workspace_not_found", "missing"));

function handlers(
  loadRoomContext: NonNullable<CoreLinkHandlers["loadRoomContext"]>,
  extra: Partial<CoreLinkHandlers> = {},
): CoreLinkHandlers {
  return {
    ...extra,
    startWorkspace: missing,
    openWorkspace: missing,
    retireWorkspace: missing,
    listWorkspaces: () => Promise.resolve({ workspaces: [] }),
    listRepositories: () => Promise.resolve({ repositories: [] }),
    listProviders: () => listHostedProviders({ PATH: "" }),
    createDecoder: decoder,
    readTranscript: missing,
    recordOutgrownCommand: async () => ({ status: "unknown_session" }),
    recordSessionExit: () => Promise.resolve({ status: "unknown_session" }),
    recordTurnUsage: (_session, _accounting, usage) =>
      Promise.resolve({ status: "recorded", recorded: usage.length, duplicates: 0, dropped: 0 }),
    loadRoomContext,
  };
}

/** A resident process the test writes to line by line, as a session host does. */
function link(
  loadRoomContext: NonNullable<CoreLinkHandlers["loadRoomContext"]>,
  extra?: Partial<CoreLinkHandlers>,
) {
  const written: Record<string, unknown>[] = [];
  const queued: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  async function* input() {
    for (;;) {
      const line = queued.shift();
      if (line !== undefined) yield line;
      else if (ended) return;
      else await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  const served = new CoreLinkServer(handlers(loadRoomContext, extra), (line) =>
    written.push(JSON.parse(line) as Record<string, unknown>),
  ).serve(input());
  const push = (line: string | undefined) => {
    if (line === undefined) ended = true;
    else queued.push(line);
    wake?.();
  };
  return {
    written,
    send: (request: object) => push(`${JSON.stringify(request)}\n`),
    answer: (id: number) => written.find((response) => response.id === id),
    end: () => {
      push(undefined);
      return served;
    },
  };
}

const open = (id: number, decoderId: string, deliveries = true) => ({
  kind: "decoder.open",
  id,
  decoderId,
  provider: "claude",
  sessionId: elioSession,
  ...(deliveries ? { deliveries: true } : {}),
});

afterEach(() => vi.useRealTimers());

describe("opening a routed decoder", () => {
  it("answers once its conversation is known, and then a turn's text calls nobody", async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const known = new Promise<void>((resolve) => (release = resolve));
    const core = link(async () => {
      await known;
      return context;
    });
    core.send(open(1, "dec_room"));
    await vi.advanceTimersByTimeAsync(DECODER_ROOM_WAIT_MS / 2);
    expect(core.answer(1)).toBeUndefined();

    release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(1)).toMatchObject({ kind: "decoder.decoded", events: [] });
    // The session host sends the decoder's first request only after the answer.
    core.send({ kind: "decoder.output", id: 2, decoderId: "dec_room", data: turn });
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(2)).toMatchObject({ kind: "decoder.decoded" });
    expect(core.answer(2)).not.toHaveProperty("deliveries");
    vi.useRealTimers();
    await core.end();
  });

  it("answers without its conversation once the wait is over, and other decoders meanwhile", async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const known = new Promise<void>((resolve) => (release = resolve));
    const core = link(async () => {
      await known;
      return null;
    });
    core.send(open(1, "dec_room"));
    core.send(open(2, "dec_plain", false));
    core.send({ kind: "decoder.output", id: 3, decoderId: "dec_plain", data: turn });
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(1)).toBeUndefined();
    expect(core.answer(2)).toMatchObject({ kind: "decoder.decoded" });
    expect(core.answer(3)).not.toHaveProperty("deliveries");

    await vi.advanceTimersByTimeAsync(DECODER_ROOM_WAIT_MS);
    expect(core.answer(1)).toMatchObject({ kind: "decoder.decoded", events: [] });
    // The link still lets the read finish before it ends, as it did before.
    release?.();
    vi.useRealTimers();
    await core.end();
  });

  it("waits likewise when the session host names a decoder it opened unnamed", async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const known = new Promise<void>((resolve) => (release = resolve));
    const core = link(async () => {
      await known;
      return context;
    });
    core.send({ kind: "decoder.open", id: 1, decoderId: "dec_room", provider: "claude" });
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(1)).toMatchObject({ kind: "decoder.decoded" });

    core.send(open(2, "dec_room"));
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(2)).toBeUndefined();
    release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(core.answer(2)).toMatchObject({ kind: "decoder.decoded", events: [] });
    vi.useRealTimers();
    await core.end();
  });
});

describe("a session on outdated settings (ADR-1065)", () => {
  const renewing = (id: number) => ({ ...open(id, `dec_${id}`), renews: true });

  it("is told only to a session host that renews, with the opening's answer", async () => {
    const asked: string[] = [];
    let outdated = true;
    const core = link(async () => context, {
      settingsOutdated: async (provider, sessionId) => {
        asked.push(`${provider} ${sessionId}`);
        return outdated;
      },
    });
    core.send(open(1, "dec_1"));
    core.send(renewing(2));
    await vi.waitFor(() => expect(core.answer(2)).toBeDefined());
    outdated = false;
    core.send(renewing(3));
    await vi.waitFor(() => expect(core.answer(3)).toBeDefined());
    expect(core.answer(1)).not.toHaveProperty("settingsOutdated");
    expect(core.answer(2)).toMatchObject({ settingsOutdated: true });
    expect(core.answer(3)).not.toHaveProperty("settingsOutdated");
    expect(asked).toEqual([`claude ${elioSession}`, `claude ${elioSession}`]);
    await core.end();
  });

  it("opens all the same when the settings cannot be read, and reports why", async () => {
    const reports: string[] = [];
    const core = link(async () => context, {
      settingsOutdated: () =>
        Promise.reject(Object.assign(new Error("denied"), { code: "EACCES" })),
      report: (line) => void reports.push(line),
    });
    core.send(renewing(1));
    await vi.waitFor(() => expect(core.answer(1)).toBeDefined());
    expect(core.answer(1)).toMatchObject({ kind: "decoder.decoded", events: [] });
    expect(core.answer(1)).not.toHaveProperty("settingsOutdated");
    expect(reports).toEqual(["session_settings_unread EACCES"]);
    await core.end();
  });
});

describe("a slow read of a session's settings (ADR-1065)", () => {
  it("holds the opening no longer than its bound, and reports that it was late", async () => {
    const reports: string[] = [];
    const core = link(async () => context, {
      settingsOutdated: () => new Promise<boolean>(() => undefined),
      report: (line) => void reports.push(line),
    });
    core.send({ ...open(1, "dec_1"), renews: true });
    await vi.waitFor(() => expect(core.answer(1)).toBeDefined(), { timeout: 5_000 });
    expect(core.answer(1)).not.toHaveProperty("settingsOutdated");
    expect(reports).toEqual(["session_settings_unread late"]);
    await core.end();
  });
});

describe("a decoder's mark on a held answer (ADR-0985)", () => {
  it("reaches only a session host that asked for it when it opened the decoder", async () => {
    const answer = { kind: "item", content: { kind: "agent_message", text: "The answer." } };
    const notice = { kind: "lervo_notice", code: ANSWER_HELD, parameters: {} };
    const held = { kind: "answer_held", createdAtMs: 7 };
    const data = Buffer.from(JSON.stringify([answer, held])).toString("base64");
    const core = link(async () => null);
    // Two sessions: a second decoder of one session takes the place of its first.
    const other = "5e6f7a8b-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
    core.send({ ...open(1, "dec_asks", false), sessionId: other, heldAnswers: true });
    core.send(open(2, "dec_plain", false));
    // The session host sends a decoder's output only after its open is answered.
    await vi.waitFor(() => expect([core.answer(1), core.answer(2)]).not.toContain(undefined));
    core.send({ kind: "decoder.output", id: 3, decoderId: "dec_asks", data });
    core.send({ kind: "decoder.output", id: 4, decoderId: "dec_plain", data });
    await core.end();
    expect(core.answer(3)).toMatchObject({
      events: [answer, { kind: "item", content: notice, createdAtMs: 7 }],
    });
    expect(core.answer(4)).toMatchObject({ events: [answer] });
  });
});
