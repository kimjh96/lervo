import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import {
  backedWorkReader,
  shortCommit,
  shortItem,
} from "../src/features/conversation/model/backed-work";
import { isUnsent, mentionJudgments } from "../src/features/conversation/model/mention-judgments";
import { OpeningReads } from "../src/features/conversation/model/opening-reads";

const user = (id: string): ConversationItem => ({
  kind: "user_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  text: id,
});
const said = (id: string): ConversationItem => ({
  kind: "agent_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  text: id,
});
const tool = (id: string): ConversationItem => ({
  kind: "tool_activity",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  name: "Bash",
  summary: "",
});
/** The core's work_mentions line, with each backed name as `<agent ID> <item ID>`. */
const mentions = (id: string, backed: readonly string[]): ConversationItem => ({
  kind: "lervo_notice",
  itemId: id,
  createdAtMs: 7,
  state: "complete",
  code: "work_mentions",
  parameters: Object.fromEntries(backed.map((pair, index) => [`mention${index}`, pair])),
});

/** The core's work_mentions line that judged every message of the turn (pli_6e2c6336). */
const turnMentions = (id: string, backed: readonly string[]): ConversationItem => {
  const line = mentions(id, backed);
  return line.kind === "lervo_notice"
    ? { ...line, parameters: { turn: "true", ...line.parameters } }
    : line;
};
/** The session host's mark where the agent stopped. */
const ended = (id: string): ConversationItem => ({
  kind: "lervo_notice",
  itemId: id,
  createdAtMs: 5,
  state: "complete",
  code: "turn_ended",
  parameters: {},
});
const delivered = (id: string): ConversationItem => ({
  kind: "peer_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  from: "Yuna",
  text: id,
});

describe("which @Name mentions in an agent's message a work record backs (rule_5a63f674)", () => {
  it("takes the newest line after a message, so a held end's correction turns a pill backed (pli_9b55c606)", () => {
    const judged = mentionJudgments(
      [
        said("a1"),
        mentions("n1", ["agt_orin pli_1"]),
        mentions("n2", ["agt_orin pli_1", "agt_yuna pli_2"]),
      ],
      () => "agt_juno",
    );
    expect(isUnsent("agt_yuna", judged.get("a1")!)).toBe(false);
    expect(judged.get("a1")?.backed.get("agt_yuna")).toBe("pli_2");
  });

  it("reads the line after the message's turn, in the message's own session", () => {
    const judged = mentionJudgments(
      [
        user("u1"),
        said("a1"),
        tool("t1"),
        said("a2"),
        mentions("n1", ["agt_orin pli_1"]),
        said("ses_b:b1"),
        mentions("ses_b:n2", []),
      ],
      (itemId) => (itemId.startsWith("ses_b:") ? "agt_haru" : "agt_eren"),
    );
    // The line follows the turn's last agent message, not every message of the turn.
    expect(judged.has("a1")).toBe(false);
    expect(judged.get("a2")).toEqual({
      sender: "agt_eren",
      backed: new Map([["agt_orin", "pli_1"]]),
      // When the core judged the names, so the work is read as that turn left it.
      atMs: 7,
      judged: true,
    });
    // A line with no names says every name in the message is unbacked.
    expect(judged.get("ses_b:b1")).toEqual({
      sender: "agt_haru",
      backed: new Map(),
      atMs: 7,
      judged: true,
    });
  });

  it("judges nothing when there is no line, or across the owner's turn", () => {
    expect(mentionJudgments([said("a1")], () => "agt_eren").size).toBe(0);
    expect(
      mentionJudgments([said("a1"), user("u1"), mentions("n1", [])], () => "agt_eren").size,
    ).toBe(0);
  });

  it("judges every message of a held turn with a whole-turn line, as at 01:42Z (pli_35342c24)", () => {
    // The turn named Noel and Yuna in i1c1e, a Stop hook kept it going, and it ended with i1c21,
    // which names nobody; the line backs Noel's review and leaves Yuna unbacked.
    const judged = mentionJudgments(
      [
        delivered("d1"),
        said("i1c1e"),
        tool("t1"),
        said("i1c21"),
        ended("e1"),
        turnMentions("n1", ["agt_noel pli_review"]),
      ],
      () => "agt_eren",
    );
    for (const message of ["i1c1e", "i1c21"]) {
      expect(isUnsent("agt_noel", judged.get(message)!)).toBe(false);
      expect(isUnsent("agt_yuna", judged.get(message)!)).toBe(true);
    }
  });

  it("keeps a line from an older core on the turn's last message alone", () => {
    const judged = mentionJudgments(
      [said("a1"), said("a2"), ended("e1"), mentions("n1", [])],
      () => "agt_eren",
    );
    expect(judged.has("a1")).toBe(false);
    expect(judged.get("a2")?.judged).toBe(true);
  });

  it("never reaches a turn before the one the line ends", () => {
    const judged = mentionJudgments(
      [
        said("a1"),
        ended("e1"),
        said("a2"),
        ended("e2"),
        turnMentions("n2", []),
        // Without a mark or a message between, the line about the turn before still ends it.
        said("a3"),
        turnMentions("n3", []),
        // A session that marks no turn end starts one at a delivered message.
        said("ses_b:b1"),
        delivered("ses_b:d1"),
        said("ses_b:b2"),
        turnMentions("ses_b:n4", []),
      ],
      () => "agt_eren",
    );
    expect([...judged.keys()].toSorted()).toEqual(["a2", "a3", "ses_b:b2"]);
  });

  it("keeps a message delivered mid-turn inside the turn where turns are marked", () => {
    const judged = mentionJudgments(
      [ended("e0"), said("a1"), delivered("d1"), said("a2"), ended("e1"), turnMentions("n1", [])],
      () => "agt_eren",
    );
    expect([...judged.keys()]).toEqual(["a1", "a2"]);
  });

  it("keeps a message delivered mid-turn inside a session's first turn, and a trimmed window's", () => {
    // The host marks the first turn's end too, so a mark after the reply already says the session
    // marks its turns; the first turn shown, after the owner's message or at the window's start,
    // keeps both messages (Orin, #1334).
    for (const start of [[], [user("u1")]]) {
      const judged = mentionJudgments(
        [
          ...start,
          said("a1"),
          delivered("d1"),
          said("a2"),
          ended("e1"),
          turnMentions("n1", ["agt_noel pli_review"]),
        ],
        () => "agt_eren",
      );
      expect([...judged.keys()]).toEqual(["a1", "a2"]);
      expect(isUnsent("agt_noel", judged.get("a1")!)).toBe(false);
    }
  });

  it("ends a turn at its line, so a later line about the next turn never reaches back", () => {
    // Without a mark between, only the line bounds the turn (Orin, #1334).
    const judged = mentionJudgments(
      [said("a1"), turnMentions("n1", ["agt_noel pli_review"]), said("a2"), turnMentions("n2", [])],
      () => "agt_eren",
    );
    expect(isUnsent("agt_noel", judged.get("a1")!)).toBe(false);
    expect(isUnsent("agt_noel", judged.get("a2")!)).toBe(true);
  });

  it("leaves the names a full whole-turn line could not carry unjudged, at 15", () => {
    const names = (count: number) =>
      Array.from({ length: count }, (_, index) => `agt_${index} pli_${index}`);
    const full = mentionJudgments([said("a1"), turnMentions("n1", names(15))], () => "agt_eren");
    expect(full.get("a1")?.judged).toBe(false);
    const fewer = mentionJudgments([said("a1"), turnMentions("n1", names(14))], () => "agt_eren");
    expect(fewer.get("a1")?.judged).toBe(true);
  });

  it("leaves the names a full line could not carry unjudged", () => {
    const full = Array.from({ length: 16 }, (_, index) => `agt_${index} pli_${index}`);
    const judged = mentionJudgments([said("a1"), mentions("n1", full)], () => "agt_eren");
    expect(judged.get("a1")?.judged).toBe(false);
    expect(judged.get("a1")?.backed.size).toBe(16);
  });
});

describe("an agent message's mentions as pills", () => {
  const judgment = {
    sender: "agt_eren",
    backed: new Map([["agt_orin", "pli_1"]]),
    atMs: 7,
    judged: true,
  };

  it("reads a name no work backs as the unsent pill, and the rest as today's pills", () => {
    expect(isUnsent("agt_haru", judgment)).toBe(true);
    expect(isUnsent("agt_orin", judgment)).toBe(false);
    // The sender's own name is neither backed nor unbacked.
    expect(isUnsent("agt_eren", judgment)).toBe(false);
  });

  it("leaves every name a pill where nothing was judged", () => {
    expect(isUnsent("agt_haru", null)).toBe(false);
    expect(isUnsent("agt_haru", { ...judgment, judged: false })).toBe(false);
  });
});

describe("a backed name's work (work.read)", () => {
  it("is asked of the core with the conversation, the record, both agents, and the line's time", async () => {
    const asked: unknown[] = [];
    const read = backedWorkReader(
      {
        run: async (command: string, arguments_?: Record<string, unknown>) => {
          asked.push([command, arguments_]);
          return { work: null } as never;
        },
      } as never,
      "wsp_room",
    );
    expect(await read({ itemId: "pli_1", from: "agt_eren", to: "agt_orin", atMs: 0 })).toBeNull();
    expect(asked).toEqual([
      [
        "work.read",
        {
          workspaceId: "wsp_room",
          itemId: "pli_1",
          fromAgentId: "agt_eren",
          toAgentId: "agt_orin",
          at: "1970-01-01T00:00:00.000Z",
        },
      ],
    ]);
  });

  it("shows commits and records as short as `lervo work` prints them", () => {
    expect(shortCommit("e9048110a7c3d2b1")).toBe("e9048110a");
    expect(shortCommit(null)).toBeNull();
    expect(shortItem("pli_f14048c6aa11bb22cc33dd44")).toBe("pli_f14048c6");
  });
});

describe("which read of a backed name opens its popover (Orin, #1030)", () => {
  it("opens nothing for a read the pointer's rest started when the pointer left before the answer", () => {
    const reads = new OpeningReads();
    const read = reads.start("rest");
    reads.left();
    expect(reads.opens(read)).toBe(false);
  });

  it("opens with a read the rest started while the pointer stays", () => {
    const reads = new OpeningReads();
    expect(reads.opens(reads.start("rest"))).toBe(true);
  });

  it("opens with a press although the pointer leaves, and only with the newest read", () => {
    const reads = new OpeningReads();
    const first = reads.start("press");
    const second = reads.start("press");
    reads.left();
    expect(reads.opens(first)).toBe(false);
    expect(reads.opens(second)).toBe(true);
  });

  it("opens nothing once the popover closed", () => {
    const reads = new OpeningReads();
    const read = reads.start("press");
    reads.closed();
    expect(reads.opens(read)).toBe(false);
  });
});
