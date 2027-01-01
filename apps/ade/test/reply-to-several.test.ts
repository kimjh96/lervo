// A reply that mentions several agents (ADE design patterns, "Sending"): one that reached some of
// them says so, and goes to the others alone when it is sent again. The outbox, the routing, and
// the room's timeline are the app's own (Bora, pli_ab6c604d).
import type { ConversationItem } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { HeldReplies } from "../src/features/conversation/model/held-replies";
import { sentImages } from "../src/features/conversation/model/images";
import {
  arrivedCopies,
  passedReplies,
  standingRows,
} from "../src/features/conversation/model/outgoing-rows";
import { ReplyOutbox } from "../src/features/conversation/model/reply-outbox";
import type { Carrier } from "../src/features/conversation/model/reply-sending";
import type { ReplyOutcome } from "../src/features/conversation/model/reply-sending";
import { roomView } from "../src/features/conversation/model/room";
import type { RoomMembers } from "../src/features/conversation/model/room-members";
import { routeTurn } from "../src/features/conversation/model/room-routing";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import type { ConversationWindow } from "../src/features/conversation/model/window";
import { type ApplicationCommands, RequestFailure, type SessionHost } from "../src/ports";
import { lentImages, noImages, storedDrafts } from "./stored-drafts";

const CARD = "reply:wsp_1";
const LEAD = "agt_lead";
const REMI = "agt_remi";
const JUNO = "agt_juno";

const clock = { now: () => 10_000, after: () => undefined };
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

const PICTURE = { mediaType: "image/png", data: "iVBO", width: 8, height: 8 } as const;
const MARK = { mediaType: "image/png", width: 8, height: 8 } as const;

const said = (itemId: string, text: string, createdAtMs = 10_050): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs,
  state: "complete",
  text,
});

const reply = (words: string, key = `sending_${words}`) => ({
  key,
  text: words,
  marks: [],
  card: { words, images: [], files: [] },
  lent: noImages,
});

const windowOf = (items: ConversationItem[]) => ({ items }) as unknown as ConversationWindow;

/** Draws the conversation as the view does: each reply's row goes to the copy that arrived. */
function draw(
  outbox: ReplyOutbox,
  lead: ConversationItem[],
  members: [string, ConversationItem[]][],
) {
  const { replies, rows } = outbox.store.getState();
  const view = roomView(
    windowOf(lead),
    LEAD,
    members.map(([agentId, items]) => ({
      agentId,
      sessionId: `ses_${agentId}`,
      window: windowOf(items),
    })),
  );
  outbox.land(
    arrivedCopies(view.window.items, replies, standingRows(view.lanes, rows, view.copies)),
  );
}

/** A conversation whose core routes each `@` turn to `agents`; those in `fails` take nothing. */
function conversation(outbox: ReplyOutbox, agents: string[], fails: Set<string>) {
  const lead: ConversationItem[] = [];
  const remi: ConversationItem[] = [];
  const got: string[] = [];
  const pictures: number[] = [];
  const take = async (
    agentId: string,
    lane: ConversationItem[] | null,
    text: string,
    images: readonly unknown[] = [],
  ) => {
    await settled();
    if (fails.has(agentId)) throw new RequestFailure("application_timeout");
    got.push(`${agentId}: ${text}`);
    pictures.push(images.length);
    const marks = images.length === 0 ? {} : { images: images.map(() => MARK) };
    lane?.push({ ...said(`itm_${got.length}`, text), ...marks } as ConversationItem);
    draw(outbox, lead, [[REMI, remi]]);
  };
  const host = {
    request: ({ text, images }: { text: string; images?: unknown[] }) =>
      take(REMI, remi, text, images),
  } as unknown as SessionHost;
  const commands = {
    run: async (
      name: string,
      input: { agentId: string; instruction: string; images?: unknown[] },
    ) => {
      if (name === "room.route") return { agents };
      await take(input.agentId, null, input.instruction, input.images);
      return { sessionId: `ses_${input.agentId}` };
    },
  } as unknown as ApplicationCommands;
  const room = {
    sessionOf: (agentId: string) => (agentId === REMI ? "ses_remi" : undefined),
    follow: () => undefined,
  } as unknown as RoomMembers;
  const send: Carrier["send"] = async (text, images, _numbering, handing) => {
    const turn = { text, images: sentImages(images), joinTakesImages: true, handing };
    const input = { host, commands, room, workspaceId: "wsp_1", leadAgentId: LEAD, ...turn };
    if ((await routeTurn(input)) === null) await take(LEAD, lead, text, images);
  };
  return { send, got, pictures };
}

const rest = async () => {
  for (let turn = 0; turn < 8; turn += 1) await settled();
};
const stages = (outbox: ReplyOutbox) =>
  outbox.store.getState().replies.map((held) => [held.text, held.stage]);
const cameBack = (outbox: ReplyOutbox) =>
  outbox.store.getState().returned?.replies.map((held) => held.text) ?? [];

afterEach(() => useRoomStore.setState({ unrouted: {} }));

describe("a reply to several agents", () => {
  it.each([
    ["another agent", [REMI, JUNO], JUNO],
    ["the lead", [REMI, LEAD], LEAD],
  ])("that %s did not take says so, and goes to that one alone again", async (_, agents, last) => {
    const saved = storedDrafts();
    const outbox = new ReplyOutbox(saved, CARD, clock);
    const fails = new Set([last]);
    const { send, got } = conversation(outbox, agents, fails);
    outbox.connect({ send, check: undefined });
    outbox.post(reply("@all ship it"));
    await rest();
    expect(got).toEqual([`${REMI}: @all ship it`]);
    expect(stages(outbox)).toEqual([["@all ship it", "partly"]]);
    expect(outbox.store.getState().replies[0]?.cause?.kind).toBe("failed");
    expect(cameBack(outbox)).toEqual([]);
    expect(new HeldReplies(saved, CARD).read()[0]).toMatchObject({ to: agents, has: [REMI] });

    outbox.retry("sending_@all ship it");
    await rest();
    expect(stages(outbox)).toEqual([["@all ship it", "partly"]]);

    fails.clear();
    outbox.retry("sending_@all ship it");
    await rest();
    expect(got).toEqual([`${REMI}: @all ship it`, `${last}: @all ship it`]);
    expect(stages(outbox)).toEqual([]);
    expect(new HeldReplies(saved, CARD).read()).toEqual([]);
  });

  it("is history for as long as what is read starts after it, and still offered", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    outbox.connect({
      send: (_text, _images, _numbering, handing) => {
        handing.to([REMI, JUNO]);
        handing.took(REMI);
        return Promise.reject(new Error("application_timeout"));
      },
      check: undefined,
    });
    outbox.post(reply("@all ship it"));
    await settled();
    const passed = () =>
      passedReplies(outbox.store.getState().replies, [
        { window: windowOf([]) },
        { window: { ...windowOf([said("itm_9", "later", 20_000)]), hasEarlier: true } },
      ]);
    expect(passed()).toHaveLength(1);
    expect(stages(outbox)).toEqual([["@all ship it", "partly"]]);
    // It goes on its way again, and its row shows with it.
    outbox.retry("sending_@all ship it");
    expect(passed()).toEqual([]);
  });

  it("goes to each with its image, and its row to the copy that shows it", async () => {
    const drafts = storedDrafts();
    const outbox = new ReplyOutbox(drafts, CARD, clock);
    const { send, pictures } = conversation(outbox, [REMI, JUNO, LEAD], new Set([JUNO]));
    outbox.connect({ send, check: undefined });
    const card = { words: "@all look", images: [PICTURE], files: [] };
    outbox.post({
      ...reply("@all look"),
      marks: [MARK],
      card,
      lent: lentImages(drafts, [PICTURE]),
    });
    await rest();
    expect(pictures).toEqual([1]);
    expect(outbox.store.getState().replies[0]).toMatchObject({ stage: "partly", landed: true });
  });

  it("goes to the lead alone again, not to one that joined with it", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    const fails = new Set([LEAD]);
    const { send, got } = conversation(outbox, [REMI, JUNO, LEAD], fails);
    outbox.connect({ send, check: undefined });
    outbox.post(reply("@all go"));
    await rest();
    fails.clear();
    outbox.retry("sending_@all go");
    await rest();
    expect(got).toEqual([`${REMI}: @all go`, `${JUNO}: @all go`, `${LEAD}: @all go`]);
  });

  it("goes again once, under another number, however often the person presses", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    const fails = new Set([JUNO]);
    const { send, got } = conversation(outbox, [REMI, JUNO], fails);
    outbox.connect({ send, check: () => Promise.resolve("absent") });
    outbox.post(reply("@all go"));
    await rest();
    const number = () => outbox.store.getState().replies[0]?.messageId;
    const first = number();
    fails.clear();
    for (let press = 0; press < 3; press += 1) outbox.retry("sending_@all go");
    expect(number()).toMatch(/^msg_[0-9a-f]{24}$/u);
    expect(number()).not.toBe(first);
    // Nor does a late press on Dismiss let go of a reply that is on its way.
    outbox.letBe("sending_@all go");
    expect(stages(outbox)).toEqual([["@all go", "going"]]);
    await rest();
    expect(got).toEqual([`${REMI}: @all go`, `${JUNO}: @all go`]);
  });

  it("that no agent took comes back to the card", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    const { send, got } = conversation(outbox, [REMI, JUNO], new Set([REMI]));
    outbox.connect({ send, check: undefined });
    outbox.post(reply("@all ship it"));
    await rest();
    expect([got, stages(outbox), cameBack(outbox)]).toEqual([[], [], ["@all ship it"]]);
  });

  it("that failed unanswered after its first agent's copy arrived is with that agent", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    outbox.connect({
      send: async (_text, _images, _numbering, handing) => {
        handing.to([REMI, JUNO]);
        await settled();
        throw new RequestFailure("application_timeout");
      },
      check: undefined,
    });
    outbox.post(reply("@all go"));
    draw(outbox, [], [[REMI, [said("itm_1", "@all go")]]]);
    await rest();
    expect(outbox.store.getState().replies[0]).toMatchObject({ stage: "partly", has: [REMI] });
    expect(cameBack(outbox)).toEqual([]);
  });

  it("brings those behind it back to the card, in order, and stays itself", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    const { send, got } = conversation(outbox, [REMI, JUNO], new Set([JUNO]));
    outbox.connect({ send, check: undefined });
    for (const words of ["@all one", "two", "three"]) outbox.post(reply(words));
    await rest();
    expect(got).toEqual([`${REMI}: @all one`]);
    expect(stages(outbox)).toEqual([["@all one", "partly"]]);
    expect(cameBack(outbox)).toEqual(["two", "three"]);
    expect(outbox.store.getState().returned?.cause).toEqual({ kind: "behind" });
  });

  it("is left with those that have it when the person dismisses it", async () => {
    const saved = storedDrafts();
    const outbox = new ReplyOutbox(saved, CARD, clock);
    const { send, got } = conversation(outbox, [REMI, JUNO], new Set([JUNO]));
    outbox.connect({ send, check: undefined });
    outbox.post(reply("@all go"));
    await rest();
    outbox.letBe("sending_@all go");
    await rest();
    expect([got.length, stages(outbox), new HeldReplies(saved, CARD).read()]).toEqual([1, [], []]);
  });

  it("keeps its row when an earlier copy arrives later, and leaves an equal reply its own", async () => {
    const outbox = new ReplyOutbox(storedDrafts(), CARD, clock);
    const answers: { yes: () => void; no: (failure: Error) => void }[] = [];
    outbox.connect({
      send: () => new Promise((yes, no) => answers.push({ yes, no })),
      check: undefined,
    });
    const remi: ConversationItem[] = [];
    const lanes: [string, ConversationItem[]][] = [
      [REMI, remi],
      [JUNO, [said("itm_2", "@all go", 10_090)]],
    ];
    outbox.post(reply("@all go", "sending_a"));
    draw(outbox, [], lanes);
    answers[0]?.yes();
    await settled();
    outbox.post(reply("@all go", "sending_b"));
    remi.push(said("itm_1", "@all go", 10_050));
    draw(outbox, [], lanes);
    answers[1]?.no(new RequestFailure("application_timeout"));
    await settled();
    expect(cameBack(outbox)).toEqual(["@all go"]);
  });
});

describe("a reply to several agents on its way when the app ended", () => {
  /** The outbox of an app started after one that ended once `took` had the reply. */
  const again = async (took: string[], outcome: ReplyOutcome, behind: string[] = []) => {
    const saved = storedDrafts();
    const before = new ReplyOutbox(saved, CARD, clock);
    before.connect({
      send: (_text, _images, _numbering, handing) => {
        handing.to([REMI, JUNO, LEAD]);
        for (const agentId of took) handing.took(agentId);
        return new Promise(() => undefined);
      },
      check: () => Promise.resolve(outcome),
    });
    for (const words of ["@all go", ...behind]) before.post(reply(words));
    const outbox = new ReplyOutbox(storedDrafts(saved.stored), CARD, clock);
    const has: (readonly string[])[] = [];
    outbox.connect({
      send: async (_text, _images, _numbering, handing) => void has.push(handing.has),
      check: () => Promise.resolve(outcome),
    });
    await rest();
    return { outbox, has };
  };

  it("comes back unsure when nobody is known to have it", async () => {
    const { outbox } = await again([], "absent");
    expect(cameBack(outbox)).toEqual(["@all go"]);
    expect(outbox.store.getState().returned?.cause).toEqual({ kind: "unsure" });
  });

  it("goes to the others alone once the person sends it again", async () => {
    const { outbox, has } = await again([REMI], "absent", ["and then rest"]);
    expect(stages(outbox)).toEqual([["@all go", "partly"]]);
    expect(cameBack(outbox)).toEqual(["and then rest"]);
    expect(has).toEqual([]);
    outbox.retry(outbox.store.getState().replies[0]?.key ?? "");
    await rest();
    expect(has).toEqual([[REMI]]);
  });

  it("does not bring back the one after it before asking what became of that one", async () => {
    const saved = storedDrafts();
    const stored = { sentAtMs: 10_000, images: 0, kept: [] };
    const [first, second] = ["a", "b"].map((digit) => `msg_${digit.repeat(24)}`);
    new HeldReplies(saved, CARD).write([
      { ...stored, messageId: first, text: "@all go", to: [REMI, LEAD], has: [REMI] },
      { ...stored, messageId: second, text: "and rest", to: [], has: [] },
    ]);
    const outbox = new ReplyOutbox(saved, CARD, clock);
    outbox.connect({
      send: () => new Promise(() => undefined),
      check: (messageId) => Promise.resolve(messageId === second ? "written" : "absent"),
    });
    await rest();
    expect(cameBack(outbox)).toEqual([]);
    expect(stages(outbox)).toContainEqual(["@all go", "partly"]);
  });

  it("does not come back when the lead, whom it reaches last, has it", async () => {
    const { outbox } = await again([REMI, JUNO], "written");
    expect(cameBack(outbox)).toEqual([]);
    expect(stages(outbox)).not.toContainEqual(["@all go", "partly"]);
  });
});
