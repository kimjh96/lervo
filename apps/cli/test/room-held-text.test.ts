import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { heldDigest, heldMessageReader } from "../src/room-held-text.js";

const agent = (text: string, createdAtMs = 1): HostedTranscriptItem => ({
  content: { kind: "agent_message", text },
  createdAtMs,
});
const user = (text: string, createdAtMs = 1): HostedTranscriptItem => ({
  content: { kind: "user_message", text },
  createdAtMs,
});
const SENT_AT_MS = 1_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A sender's transcript that notes where each read starts and how many items it gives. */
function sender(...list: HostedTranscriptItem[]) {
  const starts: [string, number][] = [];
  let given = 0;
  const read = heldMessageReader(async (sessionId, sinceMs) => {
    starts.push([sessionId, sinceMs]);
    return (async function* () {
      for (const item of list) {
        given += 1;
        yield item;
      }
    })();
  });
  return { read, starts, given: () => given };
}

describe("a held message read back from its sender's transcript", () => {
  it("finds the sender's agent message with the digest of the message alone", async () => {
    const message = "@Haru hold the merge of #912.";
    const digest = heldDigest(message);
    const found = sender(agent("earlier"), user(message), agent(`${message}\n`), agent("later"));
    expect(await found.read("ses_a", digest, SENT_AT_MS)).toBe(`${message}\n`);
    // White space does not change the digest; another message never matches.
    expect(heldDigest("@Haru  hold the merge\nof #912.")).toBe(digest);
    const other = sender(agent("Another message."), user(message));
    expect(await other.read("ses_a", digest, SENT_AT_MS)).toBeNull();
  });

  it("starts the read a day before the message was sent, never at the transcript's start (pli_03e6289a)", async () => {
    const message = "@Haru hold the merge of #912.";
    const found = sender(agent(message, SENT_AT_MS - MINUTE));
    expect(await found.read("ses_sender", heldDigest(message), SENT_AT_MS)).toBe(message);
    expect(found.starts).toEqual([["ses_sender", SENT_AT_MS - DAY]]);
  });

  it("is unknown when the sender's transcript cannot be read", async () => {
    const read = heldMessageReader(async () => null);
    expect(await read("ses_gone", heldDigest("words"), SENT_AT_MS)).toBeNull();
  });

  it("reads no further than the message, or than the time it was sent (pli_03e6289a)", async () => {
    const message = "@Haru hold the merge of #912.";
    const digest = heldDigest(message);
    const first = sender(agent(message, SENT_AT_MS - MINUTE), agent("later", SENT_AT_MS + MINUTE));
    expect(await first.read("ses_a", digest, SENT_AT_MS)).toBe(message);
    expect(first.given()).toBe(1);
    // Said only after the old room sent it: no message it held; the read stops at the first line
    // past the send time and its leeway.
    const late = sender(
      agent("other", SENT_AT_MS - MINUTE),
      agent("past", SENT_AT_MS + 2 * MINUTE),
      agent(message, SENT_AT_MS + 3 * MINUTE),
    );
    expect(await late.read("ses_a", digest, SENT_AT_MS)).toBeNull();
    expect(late.given()).toBe(2);
    // A provider that noted the line within a minute after the send still counts.
    const noted = sender(agent(message, SENT_AT_MS + MINUTE / 2));
    expect(await noted.read("ses_a", digest, SENT_AT_MS)).toBe(message);
  });
});
