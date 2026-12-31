import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { callWords } from "../src/room-turn.js";
import { callWordsReader } from "../src/work-call-words.js";

const item = (
  kind: "agent_message" | "user_message" | "tool_activity",
  text: string,
  createdAtMs: number,
  ends: { endsTurn?: true; endsAnswer?: true } = {},
): HostedTranscriptItem =>
  ({ content: { kind, text }, createdAtMs, ...ends }) as HostedTranscriptItem;
const turnEnd = { endsTurn: true } as const;

/** A session's transcript that notes where each read starts. */
function session(...list: HostedTranscriptItem[]) {
  const starts: [string, number][] = [];
  const read = callWordsReader(async (sessionId, sinceMs) => {
    starts.push([sessionId, sinceMs]);
    return (async function* () {
      yield* list;
    })();
  });
  return { read, starts };
}
const at = (ms: number) => new Date(ms).toISOString();
const nobody = () => false;

describe("the words a work call carries (ADR-0700)", () => {
  it("starts the read at the record's change, never at the transcript's start (pli_03e6289a)", async () => {
    const changed = Date.parse("2026-12-17T03:00:00.000Z");
    const { read, starts } = session(item("agent_message", "Accepted.", changed + 1, turnEnd));
    expect(await read("ses_agent", at(changed), nobody)).toBe("Accepted.");
    expect(starts).toEqual([["ses_agent", changed]]);
  });

  it("reads nothing when the change has no readable time, or the transcript cannot be read", async () => {
    const { read, starts } = session(item("agent_message", "Accepted.", 1, turnEnd));
    expect(await read("ses_agent", "not a time", nobody)).toBeNull();
    expect(starts).toEqual([]);
    expect(await callWordsReader(async () => null)("ses_gone", at(1), nobody)).toBeNull();
  });

  it("reads the agent's message from the change time on, and nothing before it (pli_03e6289a)", async () => {
    const before = session(
      item("agent_message", "one", 1),
      item("user_message", "you", 2),
      item("agent_message", "two", 10),
      item("tool_activity", "x", 11),
    );
    expect(await before.read("ses_a", at(5), nobody)).toBe("two");
    const none = session(item("agent_message", "one", 1), item("user_message", "you", 10));
    expect(await none.read("ses_a", at(5), nobody)).toBeNull();
  });

  it("finds the last message of the turn that ran at a time, not of a later turn (pli_51776478)", async () => {
    const answered = session(
      item("user_message", "Noel asks", 10),
      item("agent_message", "Let me check.", 20),
      // `lervo work return` ran at 25.
      item("agent_message", "Accepted.", 30),
      item("user_message", "The owner writes", 40),
      item("agent_message", "I reviewed the roadmap.", 50),
    );
    expect(await answered.read("ses_a", at(25), nobody)).toBe("Accepted.");
    // The message that ends the turn, where its provider marks it.
    const marked = session(
      item("agent_message", "Accepted.", 30, turnEnd),
      item("agent_message", "After the hook.", 32),
    );
    expect(await marked.read("ses_a", at(25), nobody)).toBe("Accepted.");
    // pli_f04ac257: a Stop hook held the turn after its hand-over was shown, and it ended with one
    // short line; the words read back carry the hand-over too, as the room keeps them.
    const held = session(
      item("agent_message", "Let me check.", 20),
      item("agent_message", "@Noel, please review #1279.", 30),
      item("agent_message", "Recorded as Noel's work.", 40, turnEnd),
      item("agent_message", "@Noel, a later turn.", 50),
    );
    const addressed = (text: string) => text.startsWith("@Noel");
    expect(await held.read("ses_a", at(25), addressed)).toBe(
      "@Noel, please review #1279.\n\nRecorded as Noel's work.",
    );
    // Bora, #1353: the held answer named nobody with `@`; the transcript marks that it ended an
    // answer, so the words read back keep it, and not the text between tool calls.
    const unnamed = session(
      item("agent_message", "Reading the diff first.", 20),
      item("agent_message", "Noel, please review #1353.", 30, { endsAnswer: true }),
      item("agent_message", "Recorded.", 40, { endsTurn: true, endsAnswer: true }),
    );
    expect(await unnamed.read("ses_a", at(25), nobody)).toBe(
      "Noel, please review #1353.\n\nRecorded.",
    );
    // The owner's words that join the turn end it early here, as the reader says.
    const joined = session(
      item("agent_message", "Working.", 30),
      item("user_message", "The owner adds", 35),
      item("agent_message", "Accepted.", 38, turnEnd),
    );
    expect(await joined.read("ses_a", at(25), nobody)).toBe("Working.");
  });

  it("carries no message the provider worded, not as the last and not for its name (pli_59f549ee)", async () => {
    const retold = (text: string, at: number): HostedTranscriptItem => ({
      ...item("agent_message", text, at),
      retold: true,
    });
    const cut = session(
      item("agent_message", "@Noel, please review #1279.", 30),
      retold("The narration is in Korean. @Noel reviews.", 35),
      item("tool_activity", "x", 36),
    );
    const addressed = (text: string) => text.includes("@Noel");
    expect(await cut.read("ses_a", at(25), addressed)).toBe("@Noel, please review #1279.");
    const silent = session(retold("Checking.", 30), item("tool_activity", "x", 31));
    expect(await silent.read("ses_a", at(25), nobody)).toBeNull();
    // Such a turn spoke too, so the next user message ends it: the later turn's words are not its own
    // (Bora, #3174).
    const followed = session(
      retold("Checking.", 30),
      item("tool_activity", "x", 31),
      item("user_message", "Something else.", 60),
      item("agent_message", "About another matter.", 65, turnEnd),
    );
    expect(await followed.read("ses_a", at(25), nobody)).toBeNull();
    const words = { text: null, said: ["@Noel, now."], shown: [], retold: ["@Noel, now."] };
    expect(callWords(words, addressed)).toBeNull();
  });
});
