import { describe, expect, it } from "vitest";

import { type WorkCallTrace, workCallTraceLine, WorkCallTraces } from "../src/work-call-traces.js";

const agent = { kind: "agent", agentId: "agt_eren", workspaceId: "wsp_room" } as const;
const call = (revision: number) => ({ itemId: "pli_70ca9a7c", revision, agent });

/** Traces that keep what they say, and the sessions whose digest they read. */
function traces(digest: (sessionId: string) => Promise<string | null> = async (id) => `d:${id}`) {
  const said: WorkCallTrace[] = [];
  const read: string[] = [];
  const kept = new WorkCallTraces(
    (trace) => said.push(trace),
    (sessionId) => (read.push(sessionId), digest(sessionId)),
  );
  return { kept, said, read };
}

describe("what became of a call at a look (pli_14bd4574)", () => {
  it("is one line with the call, its revision, the reason, the session's digest and the offer", () => {
    expect(
      workCallTraceLine({
        call: call(3),
        outcome: "running",
        session: "sha256:abc",
        offer: "no_digest",
      }),
    ).toBe(
      "work_call_held reason=running item=pli_70ca9a7c revision=3 agent=agt_eren session=sha256:abc offer=no_digest",
    );
    expect(workCallTraceLine({ call: call(1), outcome: "given", session: null })).toBe(
      "work_call_given item=pli_70ca9a7c revision=1 agent=agt_eren session=none",
    );
  });

  it("says a failed look with the error's name and code, and never its message", () => {
    const error = Object.assign(new Error("ENOENT: /Users/owner/conversation.json"), {
      code: "ENOENT",
    });
    expect(workCallTraceLine({ call: call(2), outcome: "failed", session: null, error })).toBe(
      "work_call_held reason=failed item=pli_70ca9a7c revision=2 agent=agt_eren session=none error=Error:ENOENT",
    );
  });

  it("is said once for each outcome of a revision, with the digest read only then", async () => {
    const { kept, said, read } = traces();
    await kept.note({ call: call(1), outcome: "held_end", sessionId: "eren" });
    await kept.note({ call: call(1), outcome: "held_end", sessionId: "eren" });
    await kept.note({ call: call(1), outcome: "given", sessionId: "eren" });
    await kept.note({ call: call(2), outcome: "given", sessionId: "eren" });
    await kept.note({ call: call(2), outcome: "given", sessionId: "eren-2" });
    await kept.note({ call: call(2), outcome: "queued", sessionId: null });
    expect(said).toEqual([
      { call: call(1), outcome: "held_end", session: "d:eren" },
      { call: call(1), outcome: "given", session: "d:eren" },
      { call: call(2), outcome: "given", session: "d:eren" },
      { call: call(2), outcome: "given", session: "d:eren-2" },
      { call: call(2), outcome: "queued", session: null },
    ]);
    expect(read).toEqual(["eren", "eren", "eren", "eren-2"]);
  });

  it("counts an offer kept from an earlier look as the offer, and says each other offer outcome", async () => {
    const { kept, said } = traces();
    const running = { call: call(1), outcome: "running", sessionId: "eren" } as const;
    await kept.note({ ...running, offer: "offered" });
    await kept.note({ ...running, offer: "kept" });
    await kept.note({ ...running, offer: "writing" });
    expect(said.map(({ offer }) => offer)).toEqual(["offered", "writing"]);
  });

  it("says an outcome whose digest cannot be read without it", async () => {
    const { kept, said } = traces(async () => {
      throw new Error("the launch records cannot be read");
    });
    await kept.note({ call: call(1), outcome: "writing", sessionId: "juno" });
    expect(said).toEqual([{ call: call(1), outcome: "writing", session: null }]);
  });

  it("forgets the oldest outcomes past 1024, and reads nothing where nothing keeps them", async () => {
    const { kept, said } = traces();
    for (let revision = 1; revision <= 1_025; revision += 1)
      await kept.note({ call: call(revision), outcome: "queued", sessionId: null });
    await kept.note({ call: call(2), outcome: "queued", sessionId: null });
    await kept.note({ call: call(1), outcome: "queued", sessionId: null });
    expect(said).toHaveLength(1_026);
    expect(said.at(-1)?.call.revision).toBe(1);

    const read: string[] = [];
    const silent = new WorkCallTraces(undefined, async (id) => (read.push(id), id));
    await silent.note({ call: call(1), outcome: "given", sessionId: "eren" });
    expect(read).toEqual([]);
  });
});
