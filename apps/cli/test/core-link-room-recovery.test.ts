import type { HostedDecodedEvent, HostedStreamDecoder } from "@lervo/adapter-contract";
import { coreLinkProtocolDocument } from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { CommandFailure } from "../src/command-error-output.js";
import type { ConversationNote } from "../src/conversation-notes.js";
import {
  type CoreLinkHandlers,
  CoreLinkServer,
  MAX_OPEN_DECODERS,
} from "../src/core-link-server.js";
import { listHostedProviders } from "../src/hosted-session-adapters.js";
import type { DeliveredTurnEnd } from "../src/room-recovery.js";
import {
  applyRoutingChange,
  EMPTY_ROUTING_STATE,
  type RoutingState,
} from "../src/room-routing-state.js";
import type { RoutingFile } from "../src/room-routing-store.js";

const document = coreLinkProtocolDocument();
const ajv = new Ajv2020({ strict: true });
ajv.addSchema(document);
const validResponse = ajv.getSchema(`${String(document.$id)}#/$defs/CoreLinkResponse`)!;

const workspaceId = "wsp_0123456789abcdef01234567";
const sessions: Record<string, string> = {
  agt_elio: "3f1e2d3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f",
  agt_ciel: "7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
};
const team = [
  { agentId: "agt_elio", displayName: "Elio", roleName: "Product Owner" },
  { agentId: "agt_ciel", displayName: "Ciel", roleName: "Developer" },
];

/** A decoder whose output is the events its Base64 data names, so a test writes a turn's end. */
const decoder = (): HostedStreamDecoder => ({
  send: (text) => ({
    input: new Uint8Array(),
    events: [{ kind: "item", content: { kind: "user_message", text }, createdAtMs: 1 }],
  }),
  output: (bytes) => JSON.parse(Buffer.from(bytes).toString("utf8")) as HostedDecodedEvent[],
});

const data = (events: readonly HostedDecodedEvent[]) =>
  Buffer.from(JSON.stringify(events)).toString("base64");

function said(text: string): HostedDecodedEvent[] {
  return [
    { kind: "item", content: { kind: "agent_message", text }, createdAtMs: 1 },
    { kind: "status", event: "turn_finished" },
  ];
}

const missing = () => Promise.reject(new CommandFailure("workspace_not_found", "missing"));

/** A host: the routing state file its resident processes share, and what they left behind. */
function host(readTurn: () => Promise<DeliveredTurnEnd | null>) {
  let kept: RoutingState = EMPTY_ROUTING_STATE;
  const roomRouting: RoutingFile = {
    update: (changes) => Promise.resolve((kept = changes.reduce(applyRoutingChange, kept))),
  };
  const notes: ConversationNote[] = [];
  const handlers: CoreLinkHandlers = {
    startWorkspace: missing,
    openWorkspace: missing,
    retireWorkspace: missing,
    listWorkspaces: () => Promise.resolve({ workspaces: [] }),
    listRepositories: () => Promise.resolve({ repositories: [] }),
    listProviders: () => listHostedProviders({ PATH: "" }),
    createDecoder: decoder,
    readTranscript: () =>
      Promise.resolve({
        items: [
          {
            content: { kind: "agent_message", text: "Implemented." },
            createdAtMs: 9,
            endsTurn: true,
          },
        ],
        complete: true,
      }),
    recordSessionExit: () => Promise.resolve({ status: "unknown_session" }),
    recordTurnUsage: (_session, _accounting, usage) =>
      Promise.resolve({ status: "recorded", recorded: usage.length, duplicates: 0, dropped: 0 }),
    loadRoomContext: (sessionId) =>
      Promise.resolve({
        workspaceId,
        projectId: "prj_0123456789abcdef",
        repositoryRoot: "/repo",
        provider: "claude",
        leadAgentId: "agt_elio",
        agentId: Object.keys(sessions).find((agent) => sessions[agent] === sessionId) ?? "agt_elio",
        team,
        sessions: new Map(Object.entries(sessions)),
      }),
    recordRoomEvents: () => Promise.resolve(),
    writeConversationNote: (note) => Promise.resolve(void notes.push(note)),
    roomRouting,
    readDeliveredTurn: readTurn,
  };
  /**
   * Runs one resident process over `requests`, each written once the one before it settled, as a
   * session host's requests arrive apart. A request may be made from the answers so far.
   */
  const run = async (
    requests: readonly (object | ((written: Record<string, unknown>[]) => object))[],
    apartMs = 10,
  ) => {
    const written: Record<string, unknown>[] = [];
    async function* input() {
      for (const request of requests) {
        yield `${JSON.stringify(typeof request === "function" ? request(written) : request)}\n`;
        if (apartMs > 0) await new Promise((resolve) => setTimeout(resolve, apartMs));
      }
    }
    const end = await new CoreLinkServer(handlers, (line) =>
      written.push(JSON.parse(line) as Record<string, unknown>),
    ).serve(input());
    for (const response of written)
      expect(validResponse(response), JSON.stringify(response)).toBe(true);
    return { end, written };
  };
  return { run, notes, open: () => kept.receipts.length };
}

const open = (id: number, decoderId: string, agentId: string) => ({
  kind: "decoder.open",
  id,
  decoderId,
  provider: "claude",
  sessionId: sessions[agentId],
  deliveries: true,
});

type Delivery = { deliveryId: string; agentId: string; text: string };
const deliveriesOf = (written: Record<string, unknown>[], id: number) =>
  (written.find((response) => response.id === id)?.deliveries ?? []) as Delivery[];

describe("the core link across a restart of the resident core", () => {
  it("returns the answer of a turn that ended while no process followed it", async () => {
    const {
      run,
      notes,
      open: stillOpen,
    } = host(() => Promise.resolve({ text: "Implemented with a 2 s default.", ended: true }));
    // Elio mentions Ciel, the session host sends the delivery, and the process ends.
    const before = await run([
      open(1, "dec_1", "agt_elio"),
      open(2, "dec_2", "agt_ciel"),
      { kind: "decoder.send", id: 3, decoderId: "dec_1", text: "Implement retries." },
      {
        kind: "decoder.output",
        id: 4,
        decoderId: "dec_1",
        data: data(said("@Ciel please implement retries.")),
      },
      (written) => {
        const [delivery] = deliveriesOf(written, 4);
        return {
          kind: "decoder.send",
          id: 5,
          decoderId: "dec_2",
          text: delivery?.text ?? "",
          deliveryId: delivery?.deliveryId ?? "",
        };
      },
    ]);
    expect(before.end).toBe("input_closed");
    expect(deliveriesOf(before.written, 4).map((item) => item.agentId)).toEqual(["agt_ciel"]);
    expect(stillOpen()).toBe(1);
    expect(notes).toEqual([]);

    // The next process reads the state, finds the turn ended, and the first answer carries it.
    const after = await run([
      open(1, "dec_7", "agt_elio"),
      { kind: "decoder.output", id: 2, decoderId: "dec_7", data: data([]) },
      { kind: "decoder.output", id: 3, decoderId: "dec_7", data: data([]) },
    ]);
    const [answer, ...others] = deliveriesOf(after.written, 2);
    expect(others).toEqual([]);
    expect(answer?.agentId).toBe("agt_elio");
    expect(answer?.text).toContain("[Lervo room] Answer from Ciel (Developer):");
    expect(answer?.text).toContain("Implemented with a 2 s default.");
    expect(deliveriesOf(after.written, 3)).toEqual([]);
    expect(notes.map((note) => note.text)).toEqual(["Implemented with a 2 s default."]);
    expect(stillOpen()).toBe(0);
  });

  it("returns the answer once when the turn's decoder opened without its session", async () => {
    // On 2026-11-30 a session host that had not yet recorded a new process's commands opened
    // decoders without their session and without deliveries, so their turns ended unrouted.
    let reads = 0;
    const { run, notes } = host(() => {
      reads += 1;
      return Promise.resolve(
        reads === 1
          ? { text: "Reading the code.", ended: false }
          : { text: "Implemented.", ended: true },
      );
    });
    const before = await run([
      open(1, "dec_1", "agt_elio"),
      open(2, "dec_2", "agt_ciel"),
      { kind: "decoder.send", id: 3, decoderId: "dec_1", text: "Implement retries." },
      {
        kind: "decoder.output",
        id: 4,
        decoderId: "dec_1",
        data: data(said("@Ciel please implement retries.")),
      },
      (written) => {
        const [delivery] = deliveriesOf(written, 4);
        return {
          kind: "decoder.send",
          id: 5,
          decoderId: "dec_2",
          text: delivery?.text ?? "",
          deliveryId: delivery?.deliveryId ?? "",
        };
      },
    ]);
    expect(before.end).toBe("input_closed");
    expect(reads).toBe(0);

    const after = await run([
      // Ciel's turn still runs when the process starts; its decoder opens without its session.
      { kind: "decoder.open", id: 1, decoderId: "dec_2", provider: "claude" },
      { kind: "decoder.output", id: 2, decoderId: "dec_2", data: data(said("Implemented.")) },
      open(3, "dec_1", "agt_elio"),
      { kind: "decoder.output", id: 4, decoderId: "dec_1", data: data([]) },
      // The session host names the decoder before Ciel's next turn, which then begins and ends.
      open(5, "dec_2", "agt_ciel"),
      { kind: "decoder.send", id: 6, decoderId: "dec_2", text: "Thanks. Now the docs." },
      { kind: "decoder.output", id: 7, decoderId: "dec_1", data: data([]) },
      { kind: "decoder.output", id: 8, decoderId: "dec_2", data: data(said("Docs updated.")) },
      { kind: "decoder.output", id: 9, decoderId: "dec_1", data: data([]) },
    ]);
    // The unrouted decoder's own answer carries nothing; the first routed answer carries it.
    expect(deliveriesOf(after.written, 2)).toEqual([]);
    const carried = [2, 4, 7, 8, 9].flatMap((id) => deliveriesOf(after.written, id));
    expect(carried.map((item) => item.agentId)).toEqual(["agt_elio"]);
    expect(deliveriesOf(after.written, 4)).toHaveLength(1);
    expect(carried[0]?.text).toContain("Implemented.");
    expect(notes.map((note) => note.text)).toEqual(["Implemented."]);
  });

  /** A session ID of the test's own making. */
  const session = (index: number) =>
    `${index.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const decoded = (response: Record<string, unknown> | undefined) => response?.kind;

  it("keeps a resumed session's decoder when a late exit report arrives without a decoder", async () => {
    const { run } = host(() => Promise.resolve(null));
    const opened = (id: number, decoderId: string) => ({
      kind: "decoder.open",
      id,
      decoderId,
      provider: "claude",
      sessionId: session(1),
      deliveries: true,
    });
    const exited = (id: number) => ({
      kind: "session.exited",
      id,
      sessionId: session(1),
      exitCode: 0,
    });
    const { written } = await run([
      opened(1, "dec_1"),
      exited(2),
      // The session resumes at once under the same ID, and its new decoder opens.
      opened(3, "dec_2"),
      // A late, or repeated, exit report of the first run names no decoder.
      exited(4),
      { kind: "decoder.output", id: 5, decoderId: "dec_2", data: data([]) },
      { kind: "decoder.output", id: 6, decoderId: "dec_1", data: data([]) },
    ]);
    const answer = (id: number) => written.find((response) => response.id === id);
    // The new decoder lives; the earlier run's was released when the new one opened.
    expect(decoded(answer(5))).toBe("decoder.decoded");
    expect(answer(6)).toMatchObject({ kind: "core.failed", code: "decoder_not_found" });
  });

  it("opens a decoder for the 257th session once earlier sessions ended", async () => {
    const { run } = host(() => Promise.resolve(null));
    const opens = (ended: boolean) =>
      Array.from({ length: MAX_OPEN_DECODERS + 1 }, (_, index) => [
        {
          kind: "decoder.open",
          id: 2 * index + 1,
          decoderId: `dec_${index}`,
          provider: "claude",
          sessionId: session(index),
        },
        ...(ended
          ? [{ kind: "session.exited", id: 2 * index + 2, sessionId: session(index), exitCode: 0 }]
          : []),
      ]).flat();
    const last = 2 * MAX_OPEN_DECODERS + 1;
    // Today's session host never closes a decoder, and its exit reports name none.
    const ended = await run(opens(true), 0);
    expect(decoded(ended.written.find((response) => response.id === last))).toBe("decoder.decoded");
    expect(ended.written.filter((response) => response.kind === "core.failed")).toEqual([]);
    // With every session still running, the bound holds as before.
    const running = await run(opens(false), 0);
    expect(running.written.find((response) => response.id === last)).toMatchObject({
      kind: "core.failed",
      code: "decoder_limit_reached",
    });
  });

  it("routes a turn's mentions when its decoder opened again without its session", async () => {
    // On 2026-11-30 a lead's decoder routed at 03:10 and, opened again without its session by a
    // session host that had lost its record of the process's commands, routed nothing at 03:14.
    const { run } = host(() => Promise.resolve(null));
    const { written } = await run([
      open(1, "dec_1", "agt_elio"),
      open(2, "dec_2", "agt_ciel"),
      { kind: "decoder.open", id: 3, decoderId: "dec_1", provider: "claude" },
      { kind: "decoder.send", id: 4, decoderId: "dec_1", text: "Hold the merge." },
      {
        kind: "decoder.output",
        id: 5,
        decoderId: "dec_1",
        data: data(said("@Ciel please hold the merge.")),
      },
      { kind: "decoder.output", id: 6, decoderId: "dec_1", data: data([]) },
    ]);
    expect(deliveriesOf(written, 5).map((item) => item.agentId)).toEqual(["agt_ciel"]);
    expect(deliveriesOf(written, 6)).toEqual([]);
  });

  it("gives the owner's turn to an agent it mentions when only the lead received it", async () => {
    const turn = "@Ciel please hold the merge.";
    const { run } = host(() => Promise.resolve(null));
    const unchecked = await run([
      open(1, "dec_1", "agt_elio"),
      { kind: "decoder.send", id: 2, decoderId: "dec_1", text: turn },
      { kind: "decoder.output", id: 3, decoderId: "dec_1", data: data(said("On it.")) },
    ]);
    expect(deliveriesOf(unchecked.written, 3)).toMatchObject([{ agentId: "agt_ciel", text: turn }]);

    // The interface that checked the turn joins the agent with it before the lead receives it.
    const join = {
      kind: "core.command",
      id: 2,
      command: "room.join",
      arguments: { workspaceId, agentId: "agt_ciel", instruction: turn },
    };
    const checked = await run([
      open(1, "dec_1", "agt_elio"),
      join,
      { kind: "decoder.send", id: 3, decoderId: "dec_1", text: turn },
      { kind: "decoder.output", id: 4, decoderId: "dec_1", data: data(said("On it.")) },
    ]);
    expect(deliveriesOf(checked.written, 4)).toEqual([]);
  });

  it("never passes an item's turn-end mark to the session host", async () => {
    const { run } = host(() => Promise.resolve(null));
    const { written } = await run([
      { kind: "transcript.read", id: 1, workspaceId, offset: 0, limit: 500 },
    ]);
    expect(written.find((response) => response.id === 1)).toEqual({
      kind: "transcript.page",
      id: 1,
      items: [{ content: { kind: "agent_message", text: "Implemented." }, createdAtMs: 9 }],
      complete: true,
    });
  });
});
