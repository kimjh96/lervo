import type { ProjectStorage } from "@lervo/project-storage";
import type { WorkCorrection } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { readWorkCorrections } from "../src/corrected-works.js";
import { readRepeatOutcomes } from "../src/repeated-mistake-questions.js";

type Party = { kind: "agent"; agentId: string } | { kind: "owner" };
const juno: Party = { kind: "agent", agentId: "agt_juno" };
const noel: Party = { kind: "agent", agentId: "agt_noel" };
const nari: Party = { kind: "agent", agentId: "agt_nari" };

/** The ledger's changes as its events hold them, with only the fields these readers use. */
function ledger() {
  const events: { seq: number; payload: unknown }[] = [];
  /** The changes the store handed out, newest first. */
  const read = { count: 0 };
  const revisions = new Map<string, number>();
  const change = (
    itemId: string,
    occurredAt: string,
    fields: {
      worker?: Party;
      by?: Party;
      cause?: string;
      reviews?: string;
      verdicts?: unknown[];
      revision?: number;
    } = {},
  ) => {
    const revision = fields.revision ?? (revisions.get(itemId) ?? 0) + 1;
    revisions.set(itemId, revision);
    events.push({
      seq: events.length + 1,
      payload: {
        occurredAt,
        cause: fields.cause ?? "assigned",
        by: fields.by ?? nari,
        record: {
          itemId,
          revision,
          title: `work ${itemId}`,
          worker: fields.worker ?? juno,
          reviews: fields.reviews ?? null,
          verdicts: fields.verdicts ?? [],
          result: null,
        },
      },
    });
  };
  /** One work given at once and sent back at `at`. */
  const sentBack = (itemId: string, at: string, by: Party = nari, worker: Party = juno) => {
    if (!revisions.has(itemId)) change(itemId, "2026-12-01T00:00:00.000Z", { worker });
    change(itemId, at, { by, worker, cause: "returned" });
  };
  const project = {
    events: {
      list: ({ afterSeq, limit }: { afterSeq: number; limit: number }) =>
        events.filter(({ seq }) => seq > afterSeq).slice(0, limit),
      listNewestFirst: ({ beforeSeq = Infinity, limit }: { beforeSeq?: number; limit: number }) => {
        const page = events.filter(({ seq }) => seq < beforeSeq).slice(-limit);
        read.count += page.length;
        return page.reverse();
      },
    },
  } as unknown as Pick<ProjectStorage, "events">;
  return { project, change, sentBack, read };
}

const day = (date: number) => `2026-12-${String(date).padStart(2, "0")}T00:00:00.000Z`;
const window = { since: day(10), until: day(20) };
/** The kept words of each work, or of one correction of it as `work@revision`. */
const said = (words: Record<string, string>) => {
  const asked: string[] = [];
  const reasonOf = async ({ itemId, revision }: WorkCorrection) => {
    asked.push(`${itemId}@${revision}`);
    return words[`${itemId}@${revision}`] ?? words[itemId] ?? null;
  };
  return { asked, reasonOf };
};

describe("the corrections of a project's works (ADR-1060)", () => {
  it("reads each send-back by another party, oldest first, and no review", () => {
    const { project, change, sentBack } = ledger();
    sentBack("b", day(12));
    sentBack("a", day(11), { kind: "owner" });
    sentBack("b", day(13), noel);
    // A worker's own, a review's, a verdict-only review's, and one at the window's end.
    sentBack("own", day(12), juno);
    change("r", day(2), { worker: nari, reviews: "b" });
    change("r", day(12), { cause: "returned", by: juno, worker: nari, reviews: "b" });
    change("v", day(12), { cause: "returned", by: noel, verdicts: [{}] });
    sentBack("late", day(20));
    // A change of an older copy never applied, so it corrects nothing.
    change("b", day(14), { cause: "returned", revision: 3 });
    expect(readWorkCorrections(project, { since: day(1), until: day(20) })).toEqual([
      {
        itemId: "a",
        revision: 2,
        title: "work a",
        agentId: "agt_juno",
        byAgentId: null,
        at: day(11),
        reviewIds: [],
      },
      expect.objectContaining({
        itemId: "b",
        revision: 2,
        byAgentId: "agt_nari",
        reviewIds: ["r"],
      }),
      expect.objectContaining({ itemId: "b", revision: 3, byAgentId: "agt_noel" }),
    ]);
  });
});

describe("the changes a window reads (ADR-1060)", () => {
  it("counts no correction from before the window", () => {
    const { project, sentBack } = ledger();
    sentBack("before", day(9));
    sentBack("in", day(12));
    expect(readWorkCorrections(project, window).map(({ itemId }) => itemId)).toEqual(["in"]);
  });

  it("reads on past a change dated a little before the ones written earlier", () => {
    const { project, change, sentBack } = ledger();
    sentBack("in", day(10));
    // The newest page of 500 ends at a change dated 52 seconds before the window.
    change("late", "2026-12-09T23:59:08.000Z");
    for (let n = 1; n < 500; n += 1) change(`new${n}`, day(12));
    expect(readWorkCorrections(project, window).map(({ itemId }) => itemId)).toEqual(["in"]);
  });
});

describe("the open questions of a window (ADR-1060)", () => {
  it("compares with the same agent's earlier corrections on other works, newest first", async () => {
    const { project, sentBack } = ledger();
    sentBack("old", day(3));
    sentBack("new", day(4));
    sentBack("noel", day(5), nari, noel);
    sentBack("now", day(6));
    sentBack("now", day(12));
    sentBack("after", day(13), nari, noel);
    const { reasonOf } = said({
      old: "o",
      new: "n",
      noel: "x",
      "now@2": "an earlier round",
      "now@3": "w",
      after: "y",
    });
    const { outcomes, open } = await readRepeatOutcomes({
      project,
      ...window,
      kept: new Map(),
      reasonOf,
    });
    expect(outcomes).toEqual(["unjudged", "unjudged"]);
    expect(open[0]).toEqual({
      correctionId: "now@3",
      at: day(12),
      question: {
        now: { title: "work now", reason: "w" },
        earlier: [
          { title: "work new", reason: "n" },
          { title: "work old", reason: "o" },
        ],
      },
      earlierIds: ["new@2", "old@2"],
    });
    expect(open[1]).toMatchObject({ correctionId: "after@2", earlierIds: ["noel@2"] });
  });

  it("asks about at most ten reasons, each once, and reads no words past them", async () => {
    const { project, sentBack } = ledger();
    const words: Record<string, string> = { now: "w", twin: "n1" };
    sentBack("unread", "2026-12-02T00:00:00.000Z");
    for (let n = 10; n > 0; n -= 1) {
      words[`n${n}`] = `n${n}`;
      sentBack(`n${n}`, `2026-12-03T00:00:${String(30 - n)}.000Z`);
    }
    // One verdict sent two works back with the same words, another kept none, and a third said
    // the very words of now.
    words.same = "w";
    sentBack("same", "2026-12-04T12:00:00.000Z");
    sentBack("twin", day(4));
    sentBack("gone", day(5));
    sentBack("now", day(12));
    const { asked, reasonOf } = said(words);
    const { open } = await readRepeatOutcomes({ project, ...window, kept: new Map(), reasonOf });
    expect(open[0]!.earlierIds).toEqual([
      "twin@2",
      ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `n${n}@2`),
    ]);
    expect(asked).toContain("gone@2");
    expect(asked).not.toContain("unread@2");
  });

  it("keeps a verdict without its words, and names what it cannot ask", async () => {
    const { project, sentBack } = ledger();
    sentBack("first", day(11));
    sentBack("judged", day(12));
    sentBack("silent", day(13));
    sentBack("open", day(14));
    const { asked, reasonOf } = said({ first: "f", open: "o" });
    const { outcomes, open } = await readRepeatOutcomes({
      project,
      ...window,
      kept: new Map([["judged@2", "repeats"]]),
      reasonOf,
    });
    expect(outcomes).toEqual(["first", "repeats", "no_reason", "unjudged"]);
    expect(open.map(({ correctionId }) => correctionId)).toEqual(["open@2"]);
    // Words are read once each, however many corrections compare with them.
    expect(asked).toHaveLength(new Set(asked).size);
  });

  it("compares with the 30 days before a correction, and leaves older history unread", async () => {
    const { project, change, sentBack, read } = ledger();
    for (let n = 0; n < 2_000; n += 1) change(`old${n}`, "2026-10-01T00:00:00.000Z");
    change("early", "2026-11-10T00:00:00.000Z");
    sentBack("early", "2026-11-11T00:00:00.000Z");
    sentBack("now", day(12));
    sentBack("later", day(13));
    const { asked, reasonOf } = said({ early: "e", now: "w", later: "l" });
    const { outcomes, open } = await readRepeatOutcomes({
      project,
      ...window,
      kept: new Map(),
      reasonOf,
    });
    // 31 days lie between the first two.
    expect(outcomes).toEqual(["first", "unjudged"]);
    expect(open[0]!.earlierIds).toEqual(["now@2"]);
    expect(asked).not.toContain("early@2");
    expect(read.count).toBeLessThanOrEqual(500);
  });
});
