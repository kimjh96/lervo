import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { MAX_PAGE_TEXT_BYTES, WorkspaceTranscripts } from "../src/workspace-transcript-service.js";

const message = (text: string, at: number): HostedTranscriptItem => ({
  content: { kind: "agent_message", text },
  createdAtMs: at,
});

function source(items: readonly HostedTranscriptItem[]) {
  let opened = 0;
  const open = async () => {
    opened += 1;
    return (async function* () {
      yield* items;
    })();
  };
  return { open, opened: () => opened };
}

describe("workspace transcripts in pages", () => {
  it("reads page after page from one reader and ends with the transcript", async () => {
    const items = Array.from({ length: 5 }, (_, index) => message(`m${index}`, index));
    const fake = source(items);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect(await transcripts.read("wsp_1", 0, 2)).toEqual({
      items: items.slice(0, 2),
      complete: false,
    });
    expect(await transcripts.read("wsp_1", 2, 2)).toEqual({
      items: items.slice(2, 4),
      complete: false,
    });
    expect(await transcripts.read("wsp_1", 4, 2)).toEqual({
      items: items.slice(4),
      complete: true,
    });
    expect(fake.opened()).toBe(1);
  });

  it("reads a session the workspace ran before with a reader of its own", async () => {
    const asked: (string | undefined)[] = [];
    const transcripts = new WorkspaceTranscripts(async (_workspaceId, sessionId) => {
      asked.push(sessionId);
      return (async function* () {
        yield message(sessionId ?? "current", 1);
        yield message("more", 2);
      })();
    });
    expect((await transcripts.read("wsp_1", 0, 1)).items).toEqual([message("current", 1)]);
    expect((await transcripts.read("wsp_1", 0, 1, "ses_earlier")).items).toEqual([
      message("ses_earlier", 1),
    ]);
    expect((await transcripts.read("wsp_1", 1, 1)).items).toEqual([message("more", 2)]);
    expect(asked).toEqual([undefined, "ses_earlier"]);
  });

  it("starts a new reader at an offset it did not continue", async () => {
    const items = Array.from({ length: 3 }, (_, index) => message(`m${index}`, index));
    const fake = source(items);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect(await transcripts.read("wsp_1", 1, 10)).toEqual({
      items: items.slice(1),
      complete: true,
    });
    expect(await transcripts.read("wsp_1", 5, 10)).toEqual({ items: [], complete: true });
  });

  it("keeps a page within its byte bound, and reads nothing for a provider without transcripts", async () => {
    const large = "x".repeat(MAX_PAGE_TEXT_BYTES / 2 + 1);
    const fake = source([message(large, 1), message(large, 2), message("small", 3)]);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect((await transcripts.read("wsp_1", 0, 500)).items).toHaveLength(1);
    expect((await transcripts.read("wsp_1", 1, 500)).items).toHaveLength(2);
    // A tool line's detail counts toward the bound as its text does.
    const tool = (at: number): HostedTranscriptItem => ({
      content: {
        kind: "tool_activity",
        name: "Bash",
        status: "succeeded",
        calls: 1,
        detail: { subject: { kind: "command", text: large } },
      },
      createdAtMs: at,
    });
    const tools = new WorkspaceTranscripts(source([tool(1), tool(2), tool(3)]).open);
    expect((await tools.read("wsp_1", 0, 500)).items).toHaveLength(1);
    const none = new WorkspaceTranscripts(async () => null);
    expect(await none.read("wsp_1", 0, 500)).toEqual({ items: [], complete: true });
  });

  it("marks where each turn ended after the item it ended with (pli_f6518b82)", async () => {
    const ended: HostedTranscriptItem = { ...message("done", 2), endsTurn: true };
    const transcripts = new WorkspaceTranscripts(
      source([message("m0", 1), ended, message("m2", 3)]).open,
    );
    const page = await transcripts.read("wsp_1", 0, 10);
    expect(page.items.map((item) => item.content)).toEqual([
      { kind: "agent_message", text: "m0" },
      { kind: "agent_message", text: "done" },
      { kind: "lervo_notice", code: "turn_ended", parameters: {} },
      { kind: "agent_message", text: "m2" },
    ]);
    expect(page.items[2]?.createdAtMs).toBe(2);
  });
});
