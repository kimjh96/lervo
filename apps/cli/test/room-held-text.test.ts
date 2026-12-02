import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { heldDigest, heldTextIn } from "../src/room-held-text.js";

async function* items(...list: HostedTranscriptItem[]): AsyncIterable<HostedTranscriptItem> {
  yield* list;
}
const agent = (text: string): HostedTranscriptItem => ({
  content: { kind: "agent_message", text },
  createdAtMs: 1,
});
const user = (text: string): HostedTranscriptItem => ({
  content: { kind: "user_message", text },
  createdAtMs: 1,
});

describe("a held message read back from its sender's transcript", () => {
  it("finds the sender's last agent message with the digest of the message alone", async () => {
    const message = "@Haru hold the merge of #912.";
    const digest = heldDigest(message);
    expect(
      await heldTextIn(
        items(agent("earlier"), user(message), agent(`${message}\n`), agent("later")),
        digest,
      ),
    ).toBe(`${message}\n`);
    // White space does not change the digest; another message never matches.
    expect(heldDigest("@Haru  hold the merge\nof #912.")).toBe(digest);
    expect(await heldTextIn(items(agent("Another message."), user(message)), digest)).toBeNull();
  });
});
