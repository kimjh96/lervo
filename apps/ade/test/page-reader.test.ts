// A page and what its session says while it is read (ADE session-host protocol, "A page and the
// changes around it").
import type {
  ClientMessage,
  ConversationItem,
  ConversationPageMessage,
  HostMessage,
} from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { PageReader } from "../src/features/conversation/model/page-reader";
import { RecentWindows } from "../src/features/conversation/model/recent";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import { settled } from "../src/features/conversation/model/window";
import type { SessionHost } from "../src/ports";

const SESSION = "ses_1";

const item = (
  position: number,
  text: string,
  state: "streaming" | "complete" = "complete",
): ConversationItem => ({
  kind: "agent_message",
  itemId: `i${position}`,
  createdAtMs: position,
  state,
  text,
});

const page = (
  items: ConversationItem[],
  more: Partial<ConversationPageMessage> = {},
): ConversationPageMessage => ({
  kind: "conversation.page",
  requestId: "req_1",
  sessionId: SESSION,
  items,
  hasEarlier: false,
  hasLater: false,
  ...more,
});

const delta = (sequence: number, append: string, itemId = "i2", sessionId = SESSION) =>
  ({ kind: "conversation.delta", sessionId, sequence, itemId, append }) as const;

const appended = (sequence: number, ...items: ConversationItem[]) =>
  ({ kind: "conversation.appended", sessionId: SESSION, sequence, items }) as const;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A session host whose pages wait until a test answers them. */
function host() {
  const waiting: ((page: ConversationPageMessage) => void)[] = [];
  const asked: ClientMessage[] = [];
  const listeners = new Set<(message: HostMessage) => void>();
  const client = {
    connection: "connected",
    post: async () => undefined,
    send: async () => undefined,
    request: (build: () => ClientMessage) =>
      new Promise((resolve) => {
        const message = typeof build === "function" ? build() : build;
        if (message.kind !== "conversation.range") return;
        asked.push(message);
        waiting.push(resolve);
      }),
    onMessage: (listener: (message: HostMessage) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: () => () => undefined,
  } as unknown as SessionHost;
  return {
    client,
    asked,
    say: (message: HostMessage) => {
      for (const listener of listeners) listener(message);
    },
    answer: (answered: ConversationPageMessage) => waiting.shift()?.(answered),
  };
}

const texts = (items: readonly ConversationItem[] | undefined) =>
  items?.map((shown) => ("text" in shown ? shown.text : shown.kind));

describe("a page read while its session goes on", () => {
  /** The page `answered` becomes after `heard` arrived during its read. */
  async function read(
    answered: ConversationPageMessage,
    heard: Parameters<PageReader["hear"]>[0][],
  ): Promise<ConversationPageMessage> {
    const { client, answer } = host();
    const reader = new PageReader(client, () => true);
    const reading = reader.read(SESSION, "latest");
    for (const message of heard) reader.hear(message);
    answer(answered);
    return reading;
  }

  it("skips changes up to its sequence and applies the later ones in order", async () => {
    const caught = await read(page([item(2, "Hel", "streaming")], { throughSequence: 5 }), [
      delta(5, "el"),
      delta(6, "l"),
      delta(7, "o"),
    ]);
    expect(texts(caught.items)).toEqual(["Hello"]);
  });

  it("keeps an item completed after the read complete, and a new one after it", async () => {
    const caught = await read(page([item(2, "Hel", "streaming")], { throughSequence: 5 }), [
      appended(6, item(2, "Hello")),
      appended(7, item(3, "Ne", "streaming")),
      delta(8, "xt", "i3"),
    ]);
    expect(caught.items).toEqual([item(2, "Hello"), item(3, "Next", "streaming")]);
  });

  it("adds no new item to a page that more follows", async () => {
    const caught = await read(page([item(1, "Old")], { hasLater: true, throughSequence: 5 }), [
      appended(6, item(9, "New")),
    ]);
    expect(texts(caught.items)).toEqual(["Old"]);
  });

  it("applies the session's first change to a page read before it", async () => {
    const caught = await read(page([], { throughSequence: 0 }), [appended(1, item(1, "Hi"))]);
    expect(texts(caught.items)).toEqual(["Hi"]);
  });

  it("applies nothing another session said, nor anything to a page that names no sequence", async () => {
    const growing = [item(2, "Hel", "streaming")];
    const other = await read(page(growing, { throughSequence: 5 }), [delta(9, "x", "i2", "ses_2")]);
    expect(texts(other.items)).toEqual(["Hel"]);
    expect(texts((await read(page(growing), [delta(9, "el")])).items)).toEqual(["Hel"]);
  });

  it("asks for the sequence only while the session host reached knows the field", async () => {
    const { client, asked, answer } = host();
    let knows = false;
    const reader = new PageReader(client, () => knows);
    for (const next of [true, false]) {
      const reading = reader.read(SESSION, "latest");
      answer(page([]));
      await reading;
      knows = next;
    }
    expect(asked[0]).not.toHaveProperty("withSequence");
    expect(asked[1]).toMatchObject({ withSequence: true });
  });

  it("keeps nothing it heard between reads", async () => {
    const { client, answer } = host();
    const reader = new PageReader(client, () => true);
    reader.hear(delta(6, "lo"));
    const reading = reader.read(SESSION, "latest");
    answer(page([item(2, "Hel", "streaming")], { throughSequence: 5 }));
    expect(texts((await reading).items)).toEqual(["Hel"]);
  });
});

describe("a conversation opened while its reply grows", () => {
  let close = () => undefined as void;
  afterEach(() => close());

  for (const frame of ["before", "after"] as const)
    for (const [names, throughSequence, heard, shown] of [
      ["text the page holds once", 2, [delta(2, "el")], "Hel"],
      ["text sent after the page was read", 2, [delta(2, "el"), delta(3, "lo")], "Hello"],
      ["text once from an older session host", undefined, [delta(2, "el")], "Hel"],
    ] as const)
      it(`shows ${names}, with the frame ${frame} the page`, async () => {
        const session = host();
        const frames: (() => void)[] = [];
        const runFrames = () => {
          for (const run of frames.splice(0)) run();
        };
        const controller = new ConversationController(
          session.client,
          { workspaceId: "wsp_1", sessionId: SESSION, pagesNameSequence: () => true },
          (run) => frames.push(run),
          new RecentWindows(),
        );
        close = () => controller.close();
        const opening = controller.open();
        await settle();
        expect(session.asked).toMatchObject([{ withSequence: true }]);
        for (const message of heard) session.say(message);
        if (frame === "before") runFrames();
        session.answer(
          page(
            [item(1, "Earlier"), item(2, "Hel", "streaming")],
            throughSequence === undefined ? {} : { throughSequence },
          ),
        );
        await opening;
        runFrames();
        expect(texts(settled(useConversationStore.getState().window).items)).toEqual([
          "Earlier",
          shown,
        ]);
        session.say(delta(4, "!"));
        runFrames();
        expect(texts(settled(useConversationStore.getState().window).items)).toEqual([
          "Earlier",
          `${shown}!`,
        ]);
      });
});

describe("a joined agent's lane opened while its reply grows", () => {
  for (const frame of ["before", "after"] as const)
    it(`shows text sent after the page was read, and no text twice, with the frame ${frame} the page`, async () => {
      const session = host();
      const frames: (() => void)[] = [];
      const runFrames = () => {
        for (const run of frames.splice(0)) run();
      };
      const room = new RoomMembers(
        session.client,
        "agt_lead",
        () => true,
        () => true,
        (run) => frames.push(run),
      );
      room.follow([{ agentId: "agt_1", sessionId: SESSION }]);
      await settle();
      expect(session.asked).toMatchObject([{ withSequence: true }]);
      session.say(delta(2, "el"));
      session.say(delta(3, "lo"));
      if (frame === "before") runFrames();
      session.answer(page([item(2, "Hel", "streaming")], { throughSequence: 2 }));
      await settle();
      runFrames();
      expect(texts(useRoomStore.getState().members[SESSION]?.window.items)).toEqual(["Hello"]);
      room.close();
    });
});
