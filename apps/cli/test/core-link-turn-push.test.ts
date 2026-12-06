import { coreLinkProtocolDocument } from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";

import { type CoreLinkHandlers, CoreLinkServer } from "../src/core-link-server.js";
import {
  PUSHED_AT_ONCE,
  type TurnReport,
  TurnPushLink,
  type WatchedSessions,
} from "../src/core-link-turn-push.js";
import type { RoomDelivery } from "../src/room-delivery.js";

const document = coreLinkProtocolDocument();
const ajv = new Ajv2020({ strict: true });
ajv.addSchema(document);
const definition = (name: string) => ajv.getSchema(`${String(document.$id)}#/$defs/${name}`)!;
const validResponse = definition("CoreLinkResponse");
const validRequest = definition("CoreLinkRequest");

const NONE: WatchedSessions = { running: [], unknown: [] };
const turn = (n: number): RoomDelivery => ({
  deliveryId: `wrk_${n}_1`,
  workspaceId: "wsp_room",
  agentId: "agt_juno",
  sessionId: null,
  text: `Turn ${n}`,
});

function pushLink(pending: () => readonly RoomDelivery[]) {
  const written: Record<string, unknown>[] = [];
  let push: (turns: readonly RoomDelivery[]) => void = () => undefined;
  const stop = vi.fn();
  const reported = vi.fn(async ({ deliveryId }: TurnReport) => deliveryId === "wrk_1_1");
  const start = vi.fn((sink: typeof push, _sessions: WatchedSessions) => {
    push = sink;
    push(pending());
    return { reported, stop };
  });
  const link = new TurnPushLink(start, (line) => written.push(JSON.parse(line)));
  return {
    link,
    written,
    start,
    stop,
    reported,
    push: (turns: readonly RoomDelivery[]) => push(turns),
  };
}

describe("turns the core starts (core link, `turns.watch`)", () => {
  it("has a request and a message in the contract", () => {
    expect(validRequest({ kind: "turns.watch", id: 1, running: ["s1"], unknown: ["s2"] })).toBe(
      true,
    );
    expect(validRequest({ kind: "turns.watch", id: 1 })).toBe(false);
    expect(validRequest({ kind: "turns.watch", id: 1, running: [] })).toBe(false);
    expect(validResponse({ kind: "core.turns", deliveries: [turn(1)] })).toBe(true);
    expect(validResponse({ kind: "core.turns", deliveries: [] })).toBe(false);
    expect(validResponse({ kind: "core.turns", id: 1, deliveries: [turn(1)] })).toBe(false);
  });

  it("writes nothing to a session host that never asked", () => {
    const { written, start, push } = pushLink(() => [turn(1)]);
    push([turn(2)]);
    expect(start).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it("writes what already waits when asked, and each later turn when it is due", () => {
    const { link, written, push } = pushLink(() => [turn(1)]);
    expect(link.watching({ ...NONE })).toEqual({});
    expect(written).toEqual([{ kind: "core.turns", deliveries: [turn(1)] }]);
    push([turn(2), turn(3)]);
    expect(written[1]).toEqual({ kind: "core.turns", deliveries: [turn(2), turn(3)] });
    push([]);
    expect(written).toHaveLength(2);
  });

  it("says which sessions run", () => {
    const { link, start } = pushLink(() => []);
    link.watching({ running: ["s1"], unknown: ["s2"] });
    expect(start.mock.calls[0]![1]).toEqual({
      running: ["s1"],
      unknown: ["s2"],
      messageIds: false,
      notices: false,
      nextSteps: false,
    });
  });

  it("takes a message's report before turns are asked for, and a call's only after", async () => {
    const reports: string[] = [];
    const link = new TurnPushLink(
      () => ({ reported: async () => true, stop: () => undefined }),
      () => undefined,
      async ({ deliveryId }) => {
        reports.push(deliveryId);
        return true;
      },
    );
    const message = `msg_${"a".repeat(24)}`;
    const returned = { outcome: "returned", code: "session_ended", sessionId: "s1" };
    expect(await link.reported({ deliveryId: message, ...returned })).toEqual({});
    await expect(link.reported({ deliveryId: "wrk_1", ...returned })).rejects.toMatchObject({
      code: "turn_unknown",
    });
    expect(reports).toEqual([message]);
    link.watching({ ...NONE });
    expect(await link.reported({ deliveryId: "wrk_1", ...returned })).toEqual({});
  });

  it("starts one watch however often it is asked", () => {
    const { link, start } = pushLink(() => []);
    link.watching({ ...NONE });
    link.watching({ ...NONE });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("never writes more than one message may carry, and drops none", () => {
    const { link, written, push } = pushLink(() => []);
    link.watching({ ...NONE });
    const turns = Array.from({ length: PUSHED_AT_ONCE * 2 + 1 }, (_, n) => turn(n));
    push(turns);
    for (const message of written) expect(validResponse(message)).toBe(true);
    expect(written.flatMap(({ deliveries }) => deliveries)).toEqual(turns);
  });

  it("takes how a turn went, and refuses a report that names nothing", async () => {
    const { link, reported } = pushLink(() => [turn(1)]);
    const report = { kind: "turns.report", id: 2, deliveryId: "wrk_1_1" };
    await expect(
      link.reported({ ...report, outcome: "written", sessionId: "s1" }),
    ).rejects.toThrow();
    link.watching({ ...NONE });
    expect(await link.reported({ ...report, outcome: "written", sessionId: "s1" })).toEqual({});
    expect(await link.reported({ ...report, outcome: "returned", code: "owner_stopped" })).toEqual(
      {},
    );
    expect(
      reported.mock.calls.map(([{ outcome, sessionId, code }]) => [outcome, sessionId, code]),
    ).toEqual([
      ["written", "s1", null],
      ["returned", null, "owner_stopped"],
    ]);
    for (const wrong of [
      { outcome: "written" },
      { outcome: "returned", sessionId: "s1" },
      { outcome: "unknown" },
    ])
      await expect(link.reported({ ...report, ...wrong })).rejects.toMatchObject({
        code: "arguments_invalid",
      });
    await expect(
      link.reported({ ...report, deliveryId: "wrk_2_1", outcome: "written", sessionId: "s1" }),
    ).rejects.toMatchObject({ code: "turn_unknown" });
  });

  it("writes nothing after the link stopped", () => {
    const { link, written, stop, push } = pushLink(() => []);
    link.watching({ ...NONE });
    link.stop();
    push([turn(1)]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(written).toEqual([]);
  });

  it("answers `turns.watch`, and fails it alone for a core that starts no turns", async () => {
    const work = { watch: () => ({ reported: async () => true, stop: () => undefined }) };
    for (const workLink of [() => work, undefined]) {
      const written: Record<string, unknown>[] = [];
      const server = new CoreLinkServer(
        (workLink === undefined ? {} : { workLink }) as unknown as CoreLinkHandlers,
        (line) => written.push(JSON.parse(line)),
      );
      await server.serve(
        (async function* () {
          yield `${JSON.stringify({ kind: "turns.watch", id: 4, running: [], unknown: [] })}\n`;
        })(),
      );
      expect(written).toEqual([
        workLink === undefined
          ? { kind: "core.failed", id: 4, code: "command_unsupported" }
          : { kind: "core.result", id: 4, result: {} },
      ]);
    }
  });
});
