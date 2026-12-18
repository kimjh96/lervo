import type { WorkCallAbsence } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import {
  type WorkCallNote,
  type WorkCallTrace,
  workCallTraceLine,
  WorkCallTraces,
} from "../src/work-call-traces.js";

const agent = { kind: "agent", agentId: "agt_eren", workspaceId: "wsp_room" } as const;
/** The call at `revision`, made by the change to `made` (the same revision unless said). */
const call = (revision: number, made = revision) => ({
  itemId: "pli_70ca9a7c",
  revision,
  made,
  agent,
});

const DUE = "2026-12-18T13:57:43.000Z";
const ROOT = "/repo";
const at = (seconds: number) => new Date(Date.parse(DUE) + seconds * 1_000).toISOString();

/** Traces that keep what they say, the sessions whose digest they read, and a clock to move. */
function traces(digest: (sessionId: string) => Promise<string | null> = async (id) => `d:${id}`) {
  const said: WorkCallTrace[] = [];
  const read: string[] = [];
  const clock = { now: DUE };
  const kept = new WorkCallTraces(
    (trace) => said.push(trace),
    (sessionId) => (read.push(sessionId), digest(sessionId)),
    () => clock.now,
  );
  return { kept, said, read, clock };
}

/** A note of the call as a look of ROOT finds it, due at DUE. */
const noted = (note: Omit<WorkCallNote, "root" | "dueAt">): WorkCallNote => ({
  ...note,
  root: ROOT,
  dueAt: DUE,
});

describe("what became of a call at a look (pli_14bd4574)", () => {
  it("is one line with the call, its revision, the reason, the session's digest, the offer and the wait", () => {
    expect(
      workCallTraceLine({
        call: call(3),
        outcome: "running",
        session: "sha256:abc",
        offer: "no_digest",
        waitedS: 12,
      }),
    ).toBe(
      "work_call_held reason=running item=pli_70ca9a7c revision=3 agent=agt_eren session=sha256:abc offer=no_digest waited=12s",
    );
    expect(
      workCallTraceLine({
        call: call(1),
        outcome: "given",
        session: null,
        waitedS: 3_313,
        after: { outcome: "queued", forS: 3_312 },
      }),
    ).toBe(
      "work_call_given item=pli_70ca9a7c revision=1 agent=agt_eren session=none waited=3313s after=queued/3312s",
    );
  });

  it("says a queued call with the call ahead of it, a left call with why, and an unknown wait as unknown", () => {
    const behind = { itemId: "pli_a1", revision: 2 };
    expect(
      workCallTraceLine({ call: call(4), outcome: "queued", session: null, behind, waitedS: 0 }),
    ).toBe(
      "work_call_held reason=queued item=pli_70ca9a7c revision=4 agent=agt_eren session=none behind=pli_a1@2 waited=0s",
    );
    expect(
      workCallTraceLine({
        call: call(4),
        outcome: "left",
        session: null,
        left: "hold_limited",
        waitedS: null,
        after: { outcome: "queued", forS: 60 },
      }),
    ).toBe(
      "work_call_left reason=hold_limited item=pli_70ca9a7c revision=4 agent=agt_eren waited=unknown after=queued/60s",
    );
  });

  it("says a failed look with the error's name and code, and never its message", () => {
    const error = Object.assign(new Error("ENOENT: /Users/owner/conversation.json"), {
      code: "ENOENT",
    });
    expect(
      workCallTraceLine({ call: call(2), outcome: "failed", session: null, error, waitedS: 1 }),
    ).toBe(
      "work_call_held reason=failed item=pli_70ca9a7c revision=2 agent=agt_eren session=none waited=1s error=Error:ENOENT",
    );
  });

  it("says each change of a call's outcome with how long it waited and what it did before, reading the digest only then (pli_85032d49)", async () => {
    const { kept, said, read, clock } = traces();
    await kept.note(noted({ call: call(1), outcome: "held_end", sessionId: "eren" }));
    clock.now = at(30);
    await kept.note(noted({ call: call(1), outcome: "held_end", sessionId: "eren" }));
    clock.now = at(90);
    await kept.note(noted({ call: call(1), outcome: "given", sessionId: "eren" }));
    await kept.note(noted({ call: call(2), outcome: "given", sessionId: "eren" }));
    await kept.note(noted({ call: call(2), outcome: "given", sessionId: "eren-2" }));
    clock.now = at(100);
    await kept.note(noted({ call: call(2), outcome: "queued", sessionId: null }));
    clock.now = at(160);
    await kept.note(noted({ call: call(2), outcome: "given", sessionId: "eren-2" }));
    expect(said).toEqual([
      { call: call(1), outcome: "held_end", session: "d:eren", waitedS: 0 },
      {
        call: call(1),
        outcome: "given",
        session: "d:eren",
        waitedS: 90,
        after: { outcome: "held_end", forS: 90 },
      },
      { call: call(2), outcome: "given", session: "d:eren", waitedS: 90 },
      {
        call: call(2),
        outcome: "given",
        session: "d:eren-2",
        waitedS: 90,
        after: { outcome: "given", forS: 0 },
      },
      {
        call: call(2),
        outcome: "queued",
        session: null,
        waitedS: 100,
        after: { outcome: "given", forS: 10 },
      },
      {
        call: call(2),
        outcome: "given",
        session: "d:eren-2",
        waitedS: 160,
        after: { outcome: "queued", forS: 60 },
      },
    ]);
    expect(read).toEqual(["eren", "eren", "eren", "eren-2", "eren-2"]);
  });

  it("says a queued call again when the call ahead of it changes", async () => {
    const { kept, said } = traces();
    const queued = (itemId: string) =>
      noted({ call: call(1), outcome: "queued", sessionId: null, behind: { itemId, revision: 1 } });
    await kept.note(queued("pli_a1"));
    await kept.note(queued("pli_a1"));
    await kept.note(queued("pli_b2"));
    expect(said.map(({ behind }) => behind?.itemId)).toEqual(["pli_a1", "pli_b2"]);
  });

  it("counts an offer kept from an earlier look as the offer, and says each other offer outcome", async () => {
    const { kept, said } = traces();
    const running = noted({ call: call(1), outcome: "running", sessionId: "eren" });
    await kept.note({ ...running, offer: "offered" });
    await kept.note({ ...running, offer: "kept" });
    await kept.note({ ...running, offer: "writing" });
    expect(said.map(({ offer }) => offer)).toEqual(["offered", "writing"]);
  });

  it("says an outcome whose digest cannot be read without it, and a wait it cannot time as unknown", async () => {
    const { kept, said } = traces(async () => {
      throw new Error("the launch records cannot be read");
    });
    await kept.note({
      ...noted({ call: call(1), outcome: "writing", sessionId: "juno" }),
      dueAt: "",
    });
    expect(said).toEqual([{ call: call(1), outcome: "writing", session: null, waitedS: null }]);
  });

  it("forgets the stalest call past 1024, and reads nothing where nothing keeps them", async () => {
    const { kept, said } = traces();
    for (let revision = 1; revision <= 1_025; revision += 1)
      await kept.note(noted({ call: call(revision), outcome: "queued", sessionId: null }));
    await kept.note(noted({ call: call(2), outcome: "queued", sessionId: null }));
    await kept.note(noted({ call: call(1), outcome: "queued", sessionId: null }));
    expect(said).toHaveLength(1_026);
    expect(said.at(-1)?.call.revision).toBe(1);

    const read: string[] = [];
    const silent = new WorkCallTraces(
      undefined,
      async (id) => (read.push(id), id),
      () => DUE,
    );
    await silent.note(noted({ call: call(1), outcome: "given", sessionId: "eren" }));
    silent.looked(ROOT, [], () => "gone");
    expect(read).toEqual([]);
  });
});

describe("a call a look leaves out (pli_85032d49)", () => {
  it("is said once with why, again when why changes, and forgotten once its revision is over", async () => {
    const { kept, said, clock } = traces();
    const why: { now: WorkCallAbsence | null } = { now: "hold_limited" };
    await kept.note(noted({ call: call(4), outcome: "queued", sessionId: null }));
    clock.now = at(60);
    kept.looked(ROOT, [], () => why.now);
    kept.looked(ROOT, [], () => why.now);
    clock.now = at(70);
    why.now = null;
    kept.looked(ROOT, [], () => why.now);
    clock.now = at(80);
    why.now = "changed";
    kept.looked(ROOT, [], () => why.now);
    kept.looked(ROOT, [], () => why.now);
    expect(said.slice(1)).toEqual([
      {
        call: call(4),
        outcome: "left",
        session: null,
        left: "hold_limited",
        waitedS: 60,
        after: { outcome: "queued", forS: 60 },
      },
      {
        call: call(4),
        outcome: "left",
        session: null,
        left: "unknown",
        waitedS: 70,
        after: { outcome: "left_hold_limited", forS: 10 },
      },
      {
        call: call(4),
        outcome: "left",
        session: null,
        left: "changed",
        waitedS: 80,
        after: { outcome: "left_unknown", forS: 10 },
      },
    ]);
    await kept.note(noted({ call: call(4), outcome: "given", sessionId: null }));
    expect(said.at(-1)?.after).toBeUndefined();
  });

  it("is silent for a call given and then delivered, and said for one delivered while held", async () => {
    const { kept, said } = traces();
    const other = { ...call(5), itemId: "pli_b2" };
    await kept.note(noted({ call: call(5), outcome: "given", sessionId: "eren" }));
    await kept.note(noted({ call: other, outcome: "end_unjudged", sessionId: "eren" }));
    kept.looked(ROOT, [], () => "called");
    expect(said.slice(2)).toEqual([
      {
        call: other,
        outcome: "left",
        session: null,
        left: "called",
        waitedS: 0,
        after: { outcome: "end_unjudged", forS: 0 },
      },
    ]);
    // A delivered call is over and forgotten: found again, it has nothing before it.
    await kept.note(noted({ call: other, outcome: "given", sessionId: "eren" }));
    expect(said.at(-1)).toMatchObject({ call: other, outcome: "given" });
    expect(said.at(-1)?.after).toBeUndefined();
  });

  it("follows a call through a change that makes no call, timed from when it was first found (Orin, #1839)", async () => {
    const { kept, said, clock } = traces();
    await kept.note(noted({ call: call(1), outcome: "queued", sessionId: null }));
    clock.now = at(600);
    // Its record moved to revision 2 and made no call: the look lists the same call, and the
    // records no longer say when it was made.
    kept.looked(ROOT, [call(2, 1)], () => "changed");
    await kept.note({
      ...noted({ call: call(2, 1), outcome: "given", sessionId: "eren" }),
      dueAt: "",
    });
    // A later change made a new call, timed from its own change.
    clock.now = at(900);
    await kept.note({
      ...noted({ call: call(3), outcome: "queued", sessionId: null }),
      dueAt: at(800),
    });
    expect(said.map(workCallTraceLine)).toEqual([
      "work_call_held reason=queued item=pli_70ca9a7c revision=1 agent=agt_eren session=none waited=0s",
      "work_call_given item=pli_70ca9a7c revision=2 agent=agt_eren session=d:eren waited=600s after=queued/600s",
      "work_call_held reason=queued item=pli_70ca9a7c revision=3 agent=agt_eren session=none waited=100s",
    ]);
  });

  it("leaves a call the look still lists, and a call of another repository, unsaid", async () => {
    const { kept, said } = traces();
    await kept.note(noted({ call: call(6), outcome: "held_end", sessionId: "eren" }));
    await kept.note({
      ...noted({ call: call(7), outcome: "held_end", sessionId: "eren" }),
      root: "/other",
    });
    kept.looked(ROOT, [call(6)], () => "gone");
    expect(said).toHaveLength(2);
  });

  it("names the 12-18 wait of pli_90a64ee6@4 at each change, and on its given line (pli_85032d49)", async () => {
    // 13:57:43Z the call went out to a turn the host did not take; the next looks found the agent
    // given another call first, then a limit held the agent, and at 14:52:56Z it went out again.
    const { kept, said, clock } = traces();
    const late = { itemId: "pli_90a64ee6", revision: 4, made: 4, agent };
    const ahead = { itemId: "pli_5c895968", revision: 2 };
    await kept.note(noted({ call: late, outcome: "given", sessionId: "eren" }));
    clock.now = at(600);
    await kept.note(noted({ call: late, outcome: "queued", sessionId: null, behind: ahead }));
    clock.now = at(1_200);
    kept.looked(ROOT, [], () => "hold_limited");
    clock.now = at(3_313);
    await kept.note(noted({ call: late, outcome: "given", sessionId: "eren" }));
    expect(said.map(workCallTraceLine)).toEqual([
      "work_call_given item=pli_90a64ee6 revision=4 agent=agt_eren session=d:eren waited=0s",
      "work_call_held reason=queued item=pli_90a64ee6 revision=4 agent=agt_eren session=none behind=pli_5c895968@2 waited=600s after=given/600s",
      "work_call_left reason=hold_limited item=pli_90a64ee6 revision=4 agent=agt_eren waited=1200s after=queued/600s",
      "work_call_given item=pli_90a64ee6 revision=4 agent=agt_eren session=d:eren waited=3313s after=left_hold_limited/2113s",
    ]);
  });
});
