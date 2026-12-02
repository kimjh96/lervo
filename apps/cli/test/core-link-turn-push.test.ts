import { coreLinkProtocolDocument } from "@lervo/session-host-contract";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it, vi } from "vitest";

import { type CoreLinkHandlers, CoreLinkServer } from "../src/core-link-server.js";
import { PUSHED_AT_ONCE, TurnPushLink } from "../src/core-link-turn-push.js";
import type { RoomDelivery } from "../src/room-delivery.js";

const document = coreLinkProtocolDocument();
const ajv = new Ajv2020({ strict: true });
ajv.addSchema(document);
const definition = (name: string) => ajv.getSchema(`${String(document.$id)}#/$defs/${name}`)!;
const validResponse = definition("CoreLinkResponse");
const validRequest = definition("CoreLinkRequest");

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
  const start = vi.fn((sink: typeof push) => {
    push = sink;
    push(pending());
    return { stop };
  });
  const link = new TurnPushLink(start, (line) => written.push(JSON.parse(line)));
  return { link, written, start, stop, push: (turns: readonly RoomDelivery[]) => push(turns) };
}

describe("turns the core starts (core link, `turns.watch`)", () => {
  it("has a request and a message in the contract", () => {
    expect(validRequest({ kind: "turns.watch", id: 1 })).toBe(true);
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
    expect(link.watching()).toEqual({});
    expect(written).toEqual([{ kind: "core.turns", deliveries: [turn(1)] }]);
    push([turn(2), turn(3)]);
    expect(written[1]).toEqual({ kind: "core.turns", deliveries: [turn(2), turn(3)] });
    push([]);
    expect(written).toHaveLength(2);
  });

  it("starts one watch however often it is asked", () => {
    const { link, start } = pushLink(() => []);
    link.watching();
    link.watching();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("never writes more than one message may carry, and drops none", () => {
    const { link, written, push } = pushLink(() => []);
    link.watching();
    const turns = Array.from({ length: PUSHED_AT_ONCE * 2 + 1 }, (_, n) => turn(n));
    push(turns);
    for (const message of written) expect(validResponse(message)).toBe(true);
    expect(written.flatMap(({ deliveries }) => deliveries)).toEqual(turns);
  });

  it("writes nothing after the link stopped", () => {
    const { link, written, stop, push } = pushLink(() => []);
    link.watching();
    link.stop();
    push([turn(1)]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(written).toEqual([]);
  });

  it("answers `turns.watch`, and fails it alone for a core that starts no turns", async () => {
    for (const watchTurns of [() => ({ stop: () => undefined }), undefined]) {
      const written: Record<string, unknown>[] = [];
      const server = new CoreLinkServer(
        (watchTurns === undefined ? {} : { watchTurns }) as unknown as CoreLinkHandlers,
        (line) => written.push(JSON.parse(line)),
      );
      await server.serve(
        (async function* () {
          yield `${JSON.stringify({ kind: "turns.watch", id: 4 })}\n`;
        })(),
      );
      expect(written).toEqual([
        watchTurns === undefined
          ? { kind: "core.failed", id: 4, code: "command_unsupported" }
          : { kind: "core.result", id: 4, result: {} },
      ]);
    }
  });
});
