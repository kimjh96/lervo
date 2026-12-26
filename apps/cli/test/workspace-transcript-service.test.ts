import type { HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { MAX_PAGE_TEXT_BYTES, WorkspaceTranscripts } from "../src/workspace-transcript-service.js";

const message = (text: string, at: number): HostedTranscriptItem => ({
  content: { kind: "agent_message", text },
  createdAtMs: at,
});

function source(items: readonly HostedTranscriptItem[]) {
  const afters: (string | undefined)[] = [];
  const open = async (_workspaceId: string, { after }: { after: string | undefined }) => {
    afters.push(after);
    const read = (async function* () {
      yield* items;
    })();
    return { kind: "open" as const, items: read };
  };
  return { open, opened: () => afters.length, afters };
}

const page = (offset: number, limit: number, after?: string) => ({
  offset,
  limit,
  ...(after === undefined ? {} : { after }),
});

describe("workspace transcripts in pages", () => {
  it("reads page after page from one reader and ends with the transcript", async () => {
    const items = Array.from({ length: 5 }, (_, index) => message(`m${index}`, index));
    const fake = source(items);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect(await transcripts.read("wsp_1", page(0, 2))).toEqual({
      items: items.slice(0, 2),
      complete: false,
    });
    expect(await transcripts.read("wsp_1", page(2, 2))).toEqual({
      items: items.slice(2, 4),
      complete: false,
    });
    expect(await transcripts.read("wsp_1", page(4, 2))).toEqual({
      items: items.slice(4),
      complete: true,
    });
    expect(fake.opened()).toBe(1);
  });

  it("reads a session the workspace ran before with a reader of its own", async () => {
    const asked: (string | undefined)[] = [];
    const transcripts = new WorkspaceTranscripts(async (_workspaceId, { sessionId }) => {
      asked.push(sessionId);
      const items = (async function* () {
        yield message(sessionId ?? "current", 1);
        yield message("more", 2);
      })();
      return { kind: "open" as const, items };
    });
    expect((await transcripts.read("wsp_1", page(0, 1))).items).toEqual([message("current", 1)]);
    expect(
      (await transcripts.read("wsp_1", { ...page(0, 1), sessionId: "ses_earlier" })).items,
    ).toEqual([message("ses_earlier", 1)]);
    expect((await transcripts.read("wsp_1", page(1, 1))).items).toEqual([message("more", 2)]);
    expect(asked).toEqual([undefined, "ses_earlier"]);
  });

  it("starts a new reader at an offset it did not continue", async () => {
    const items = Array.from({ length: 3 }, (_, index) => message(`m${index}`, index));
    const fake = source(items);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect(await transcripts.read("wsp_1", page(1, 10))).toEqual({
      items: items.slice(1),
      complete: true,
    });
    expect(await transcripts.read("wsp_1", page(5, 10))).toEqual({ items: [], complete: true });
  });

  it("keeps a page within its byte bound, and reads nothing for a provider without transcripts", async () => {
    const large = "x".repeat(MAX_PAGE_TEXT_BYTES / 2 + 1);
    const fake = source([message(large, 1), message(large, 2), message("small", 3)]);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect((await transcripts.read("wsp_1", page(0, 500))).items).toHaveLength(1);
    expect((await transcripts.read("wsp_1", page(1, 500))).items).toHaveLength(2);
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
    expect((await tools.read("wsp_1", page(0, 500))).items).toHaveLength(1);
    const none = new WorkspaceTranscripts(async () => ({ kind: "none" }));
    expect(await none.read("wsp_1", page(0, 500))).toEqual({ items: [], complete: true });
  });

  it("marks where each turn ended after the item it ended with (pli_f6518b82)", async () => {
    const ended: HostedTranscriptItem = { ...message("done", 2), endsTurn: true };
    const transcripts = new WorkspaceTranscripts(
      source([message("m0", 1), ended, message("m2", 3)]).open,
    );
    const read = await transcripts.read("wsp_1", page(0, 10));
    expect(read.items.map((item) => item.content)).toEqual([
      { kind: "agent_message", text: "m0" },
      { kind: "agent_message", text: "done" },
      { kind: "lervo_notice", code: "turn_ended", parameters: {} },
      { kind: "agent_message", text: "m2" },
    ]);
    expect(read.items[2]?.createdAtMs).toBe(2);
  });

  it("marks a held answer only for a host that asks, and settles the mark with it (ADR-0985)", async () => {
    const held: HostedTranscriptItem = {
      ...message("answer", 1),
      answerHeld: true,
      resumeAfter: "A",
    };
    const ended: HostedTranscriptItem = { ...message("done", 2), endsTurn: true };
    const transcripts = new WorkspaceTranscripts(source([held, ended]).open);
    const codes = (items: readonly HostedTranscriptItem[]) =>
      items.map(({ content }) => (content.kind === "lervo_notice" ? content.code : "message"));
    // One reader each: the same offset with and without the marks is another read.
    const plain = await transcripts.read("wsp_1", page(0, 1));
    const marked = await transcripts.read("wsp_1", { ...page(0, 2), heldAnswers: true });
    expect(codes(plain.items)).toEqual(["message"]);
    expect(codes(marked.items)).toEqual(["message", "answer_held"]);
    expect(marked.items[1]).toMatchObject({ createdAtMs: 1, resumeAfter: "A" });
    expect(marked.items[0]?.resumeAfter).toBeUndefined();
    const plainRest = await transcripts.read("wsp_1", page(1, 5));
    const markedRest = await transcripts.read("wsp_1", { ...page(2, 5), heldAnswers: true });
    expect(codes(plainRest.items)).toEqual(["message", "turn_ended"]);
    expect(codes(markedRest.items)).toEqual(["message", "turn_ended"]);
    // At the offset a plain reader waits at, a read that asks for the marks still gets them.
    await transcripts.read("wsp_1", page(0, 1));
    const crossed = await transcripts.read("wsp_1", { ...page(1, 5), heldAnswers: true });
    expect(codes(crossed.items)).toEqual(["answer_held", "message", "turn_ended"]);
  });
});

describe("a transcript read that resumes after a mark (ADR-0824)", () => {
  const marked = (text: string, at: number, mark: string): HostedTranscriptItem => ({
    ...message(text, at),
    resumeAfter: mark,
  });

  it("gives the latest mark and the items before it on the last page only", async () => {
    const items = [marked("m0", 0, "A"), message("m1", 1), marked("m2", 2, "B"), message("m3", 3)];
    const transcripts = new WorkspaceTranscripts(source(items).open);
    expect((await transcripts.read("wsp_1", page(0, 2))).resume).toBeUndefined();
    expect(await transcripts.read("wsp_1", page(2, 2))).toMatchObject({
      complete: true,
      resume: { after: "B", settled: 3 },
    });
  });

  it("settles a turn's end notice with the item the turn ended with", async () => {
    const ended: HostedTranscriptItem = { ...marked("done", 1, "E"), endsTurn: true };
    const transcripts = new WorkspaceTranscripts(source([ended, message("next", 2)]).open);
    const read = await transcripts.read("wsp_1", page(0, 10));
    expect(read.resume).toEqual({ after: "E", settled: 2 });
    expect(read.items[0]?.resumeAfter).toBeUndefined();
    expect(read.items[1]).toMatchObject({ content: { code: "turn_ended" }, resumeAfter: "E" });
  });

  it("opens after the mark, counts the offset from it, and keeps a cursor per mark", async () => {
    const fake = source([message("m0", 0), message("m1", 1), message("m2", 2)]);
    const transcripts = new WorkspaceTranscripts(fake.open);
    expect((await transcripts.read("wsp_1", page(0, 2, "A"))).items).toHaveLength(2);
    // The same offset after another mark is another read.
    expect((await transcripts.read("wsp_1", page(2, 2, "B"))).items).toHaveLength(1);
    expect(await transcripts.read("wsp_1", page(2, 2, "A"))).toEqual({
      items: [message("m2", 2)],
      complete: true,
      // No item after the mark gave one, so the read's own mark still holds with none settled.
      resume: { after: "A", settled: 0 },
    });
    expect(fake.afters).toEqual(["A", "B"]);
  });

  it("closes the reader of a cursor it forgets mid-read", async () => {
    const reading = new Set<string>();
    const transcripts = new WorkspaceTranscripts(async (workspaceId) => {
      const items = (async function* () {
        reading.add(workspaceId);
        try {
          for (let index = 0; index < 3; index += 1) yield message(`m${index}`, index);
        } finally {
          reading.delete(workspaceId);
        }
      })();
      return { kind: "open", items };
    });
    for (const workspaceId of ["wsp_0", "wsp_1", "wsp_2", "wsp_3", "wsp_4"])
      expect((await transcripts.read(workspaceId, page(0, 1))).complete).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect([...reading].sort()).toEqual(["wsp_1", "wsp_2", "wsp_3", "wsp_4"]);
  });

  it("says when the mark no longer names a point of the transcript", async () => {
    const transcripts = new WorkspaceTranscripts(async () => ({ kind: "lost" }));
    expect(await transcripts.read("wsp_1", page(0, 500, "A"))).toEqual({
      items: [],
      complete: true,
      afterLost: true,
    });
  });
});
