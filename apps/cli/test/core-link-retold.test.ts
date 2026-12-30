// From the lines Claude Code prints to the words a work call carries: the decoder says which
// messages Claude Code worded itself, and no call carries them as the agent's (pli_59f549ee).
import { ClaudeHostedStreamDecoder } from "@lervo/adapter-claude";
import { describe, expect, it } from "vitest";

import type { CoreLinkHandlers } from "../src/core-link-handlers.js";
import { CoreLinkWork } from "../src/core-link-work.js";
import type { RoomContext } from "../src/room-delivery.js";
import { callWords } from "../src/room-turn.js";
import { WorkLink, type WorkLinkRoom } from "../src/work-link.js";
import type { EndedWorkTurn } from "../src/work-room.js";

const SESSION = "s1";
const CALL = `wrk_${"a".repeat(24)}_1`;
const NOW = Date.parse("2026-12-30T10:00:00.000Z");
const RETOLD = "The narration is in Korean. @Noel looks at it.";

const said = (block: object, more: object = {}) => ({
  type: "assistant",
  message: { content: [block], stop_reason: null },
  parent_tool_use_id: null,
  ...more,
});
const retold = (words: string) =>
  said(
    { type: "thinking", thinking: `${words}\n\n`, signature: "s" },
    { thinking_display: "updates" },
  );
const own = (text: string) => said({ type: "text", text });
const tool = said({ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } });
const failed = { type: "result", subtype: "error_during_execution", is_error: true };
const init = { type: "system", subtype: "init" };

/** The link's work with the real decoder and work link; the room only keeps what turns said. */
function serve() {
  const ended: EndedWorkTurn[] = [];
  /** The last words by which each of the owner's messages was judged as answered. */
  const judgedBy: (string | null)[] = [];
  const room = {
    ownerWrote: async () => undefined,
    began: async () => undefined,
    ended: async (_context: RoomContext, _sessionId: string, turn: EndedWorkTurn) =>
      void ended.push(turn),
    cutOff: async () => undefined,
    due: async () => [],
    look: () => ({ next: async () => ({ calls: [], over: { nextAt: null } }) }),
  } as unknown as WorkLinkRoom;
  const context = {
    workspaceId: "wsp_room",
    agentId: "agt_juno",
    sessions: new Map(),
  } as unknown as RoomContext;
  const link = new WorkLink(room, async () => context, {
    now: () => NOW,
    schedule: () => () => undefined,
    watchRecords: async () => () => undefined,
    notice: () => undefined,
    newItemId: () => `pli_${"b".repeat(24)}`,
    arrivals: {
      left: Promise.resolve([]),
      leftUnread: false,
      keep: async () => undefined,
      settled: async () => undefined,
      unsure: async () => undefined,
      later: async () => undefined,
    } as never,
    given: async (_arrival, lastWords) => {
      judgedBy.push(lastWords);
      return "answered";
    },
  });
  const work = new CoreLinkWork(
    { workLink: () => link } as unknown as CoreLinkHandlers,
    () => undefined,
  );
  const decoder = new ClaudeHostedStreamDecoder(() => NOW);
  /** One chunk of what Claude Code printed, passed on as the core link passes it on. */
  const print = async (...lines: readonly object[]) => {
    const text = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
    const events = decoder.output(new TextEncoder().encode(text));
    await work.due(SESSION, decoder, events, null)?.turns;
    await link.settled();
  };
  const carried = () => ended.map((turn) => callWords(turn, (text) => text.includes("@Noel")));
  return { link, print, carried, judgedBy };
}

describe("what a call carries of a turn Claude Code worded in part", () => {
  it("is the agent's own words, and nothing when it has none", async () => {
    const { link, print, carried } = serve();
    link.sent(SESSION, CALL, false);
    await print(init, own("Half done."), retold(RETOLD), tool, failed);
    link.sent(SESSION, CALL, false);
    await print(init, retold(RETOLD), tool, failed);
    expect(carried()).toEqual(["Half done.", null]);
  });

  it("holds however many such messages one chunk brings", async () => {
    const { link, print, carried } = serve();
    link.sent(SESSION, CALL, false);
    const many = Array.from({ length: 40 }, (_, at) => retold(`${RETOLD} ${at}`));
    await print(init, ...many, tool, failed);
    expect(carried()).toEqual([null]);
  });

  it("holds for the turn behind the late end of one that was judged unread", async () => {
    const { link, print, carried } = serve();
    link.watch(() => undefined, { running: [SESSION], unknown: [] });
    await link.endedUnread(SESSION);
    link.sent(SESSION, CALL, false);
    await print(failed, init, retold(RETOLD), tool, failed);
    expect(carried()).toEqual([null, null]);
  });

  it("still judges the owner's message by the last words the person was shown", async () => {
    const { link, print, judgedBy } = serve();
    await link.sent(SESSION, undefined, true, "Look at it.", `msg_${"c".repeat(24)}`);
    await link.settled();
    await print(init, own("Half done."), retold(RETOLD), tool, failed);
    expect(judgedBy).toEqual([RETOLD]);
  });
});
