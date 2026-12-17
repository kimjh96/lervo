import type { HostedSessionAdapter, HostedTranscriptItem } from "@lervo/adapter-contract";
import { describe, expect, it } from "vitest";

import { transcriptOpener, type TranscriptOpening } from "../src/workspace-transcript-open.js";

const item = (text: string, resumeAfter?: string): HostedTranscriptItem => ({
  content: { kind: "agent_message", text },
  createdAtMs: 1,
  ...(resumeAfter === undefined ? {} : { resumeAfter }),
});

/** An adapter whose transcript marks each item with its text, and resumes after any of them. */
function adapter(resumes: boolean) {
  const resumed: { sessionId: string; after: string }[] = [];
  const whole = [item("a", "A"), item("b", "B")];
  async function* items(list: HostedTranscriptItem[]) {
    yield* list;
  }
  const readTranscript = () => items(whole);
  const resumeTranscript = async ({ sessionId, after }: { sessionId: string; after: string }) => {
    resumed.push({ sessionId, after });
    return after === "A" ? items(whole.slice(1)) : null;
  };
  const fake = (resumes ? { readTranscript, resumeTranscript } : { readTranscript }) as unknown;
  return { adapter: fake as HostedSessionAdapter, resumed };
}

function opener(sessionId: () => string, resumes = true) {
  const fake = adapter(resumes);
  const open = transcriptOpener(async () => ({
    previous: { sessionId: sessionId() },
    workingDirectory: "/w",
    adapter: fake.adapter,
  }));
  return { open, resumed: fake.resumed };
}

async function all(opening: TranscriptOpening): Promise<HostedTranscriptItem[]> {
  if (opening.kind !== "open") throw new Error(opening.kind);
  const read: HostedTranscriptItem[] = [];
  for (let next = await opening.items.next(); !next.done; next = await opening.items.next())
    read.push(next.value);
  return read;
}

describe("opening a workspace session's transcript after the core's mark (ADR-0824)", () => {
  it("resumes after a mark only in the session that gave it", async () => {
    let session = "ses_1";
    const { open, resumed } = opener(() => session);
    const whole = await all(await open("wsp_1", { sessionId: undefined, after: undefined }));
    const first = whole[0]!.resumeAfter!;
    expect(whole.map(({ resumeAfter }) => resumeAfter === undefined)).toEqual([false, false]);
    expect(first).not.toBe("A");

    expect(
      (await all(await open("wsp_1", { sessionId: undefined, after: first }))).map(
        ({ content }) => content,
      ),
    ).toEqual([{ kind: "agent_message", text: "b" }]);
    expect(resumed).toEqual([{ sessionId: "ses_1", after: "A" }]);

    // The workspace's session changed: the mark names another session's transcript.
    session = "ses_2";
    expect(await open("wsp_1", { sessionId: undefined, after: first })).toEqual({ kind: "lost" });
    expect(resumed).toHaveLength(1);
  });

  it("finds a mark lost when the read names a session other than the one that gave it", async () => {
    const { open, resumed } = opener(() => "ses_1");
    const whole = await all(await open("wsp_1", { sessionId: undefined, after: undefined }));
    const first = whole[0]!.resumeAfter!;
    expect(await open("wsp_1", { sessionId: "ses_earlier", after: first })).toEqual({
      kind: "lost",
    });
    const earlier = await all(await open("wsp_1", { sessionId: "ses_earlier", after: undefined }));
    expect(
      (
        await all(
          await open("wsp_1", { sessionId: "ses_earlier", after: earlier[0]!.resumeAfter! }),
        )
      ).map(({ content }) => content),
    ).toEqual([{ kind: "agent_message", text: "b" }]);
    expect(resumed).toEqual([{ sessionId: "ses_earlier", after: "A" }]);
  });

  it("finds a mark lost when it is not the core's or the adapter no longer holds it", async () => {
    const { open } = opener(() => "ses_1");
    const whole = await all(await open("wsp_1", { sessionId: undefined, after: undefined }));
    expect(await open("wsp_1", { sessionId: undefined, after: "not a mark" })).toEqual({
      kind: "lost",
    });
    expect(await open("wsp_1", { sessionId: undefined, after: whole[1]!.resumeAfter! })).toEqual({
      kind: "lost",
    });
  });

  it("marks nothing for an adapter that cannot resume, and finds every mark lost", async () => {
    const { open } = opener(() => "ses_1", false);
    const whole = await all(await open("wsp_1", { sessionId: undefined, after: undefined }));
    expect(whole.map(({ resumeAfter }) => resumeAfter)).toEqual([undefined, undefined]);
    const marked = await all(
      await opener(() => "ses_1").open("wsp_1", { sessionId: undefined, after: undefined }),
    );
    expect(await open("wsp_1", { sessionId: undefined, after: marked[0]!.resumeAfter! })).toEqual({
      kind: "lost",
    });
  });
});
