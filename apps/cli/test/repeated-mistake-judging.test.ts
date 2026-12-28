import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import {
  REPEATED_MISTAKE_QUESTION_VERSION,
  type WorkCorrection,
} from "@lervo/repository-knowledge";
import {
  noCapabilityJsonInvocationStrategy,
  type OwnerRuleTurnCallAnswer,
  type RepeatQuestion,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { REPEATED_MISTAKE_BASELINE_ASKING } from "../src/repeated-mistake-baseline.js";
import { judgeRepeatedMistakes } from "../src/repeated-mistake-judging.js";
import {
  keepRepeatedMistakeVerdicts,
  readRepeatedMistakeVerdicts,
  type KeptRepeatedMistake,
} from "../src/repeated-mistake-verdicts.js";
import { sentBackReason } from "../src/sent-back-reason.js";
import { keepWorkWords, type WorkExchange } from "../src/work-words-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function folder() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-repeated-mistakes-"));
  roots.push(root);
  return root;
}

const at = "2026-12-20T00:00:00.000Z";
const now = new Date("2026-12-21T00:00:00.000Z");
const asking = REPEATED_MISTAKE_BASELINE_ASKING;
const { judge } = asking;

const question = (n: number): RepeatQuestion => ({
  correctionId: `now${n}@2`,
  at,
  question: {
    now: { title: "now", reason: "unreadable reads as free" },
    earlier: [
      { title: "a", reason: "the button says OK" },
      { title: "b", reason: "a failed read shows as empty" },
    ],
  },
  earlierIds: ["a@2", "b@2"],
});
const value = (verdict: "same" | "different") => ({
  schemaVersion: 1,
  problems: ["p"],
  each: [
    { earlier: 1, verdict: "different", earlierQuote: "", nowQuote: "", mistake: "" },
    {
      earlier: 2,
      verdict,
      earlierQuote: "failed read shows as empty",
      nowQuote: "unreadable reads as free",
      mistake: "A failed read looks empty.",
    },
  ],
});
const answered = (words: unknown): OwnerRuleTurnCallAnswer => ({
  status: "answered",
  value: words,
  usage: null,
});
const failed: OwnerRuleTurnCallAnswer = { status: "failed", reason: "call_failed" };

/** Judges one question per answer, and says what was kept after each group. */
async function judged(answers: OwnerRuleTurnCallAnswer[]) {
  const kept: KeptRepeatedMistake[][] = [];
  let calls = 0;
  const judging = await judgeRepeatedMistakes(
    answers.map((_, index) => question(index)),
    { judge, ask: async () => answers[calls++]! },
    {
      keep: async (verdicts) => {
        kept.push([...verdicts]);
      },
      now: () => now,
    },
  );
  return { judging, kept, calls };
}

describe("judging repeated mistakes (ADR-1060)", () => {
  it("compares with the baseline only while its judge and question are the ones asked", () => {
    expect(noCapabilityJsonInvocationStrategy(judge.provider).strongModel).toBe(judge.model);
    expect(asking.questionVersion).toBe(REPEATED_MISTAKE_QUESTION_VERSION);
  });

  it("keeps each group's verdicts, with the corrections that show the mistake", async () => {
    const { judging, kept } = await judged([
      answered(value("same")),
      answered(value("different")),
      answered(value("different")),
    ]);
    expect(judging).toEqual({ asked: 3, answered: 3, failed: 0 });
    expect(kept.map((group) => group.length)).toEqual([2, 1]);
    expect(kept[0]).toEqual([
      {
        correctionId: "now0@2",
        correctedAt: at,
        judgedAt: now.toISOString(),
        ...asking,
        verdict: "repeats",
        earlierIds: ["b@2"],
        mistake: "A failed read looks empty.",
      },
      expect.objectContaining({ verdict: "different", earlierIds: [], mistake: null }),
    ]);
  });

  it("keeps no verdict of a call that failed or answered outside the contract", async () => {
    const { judging, kept } = await judged([failed, answered(value("same")), answered({})]);
    expect(judging).toEqual({ asked: 3, answered: 1, failed: 2 });
    expect(kept.flat()).toHaveLength(1);
  });

  it("throws a fault of its own instead of counting it as a failed call", async () => {
    const fault = new RangeError("no clock");
    const judging = judgeRepeatedMistakes(
      [question(0)],
      { judge, ask: async () => answered(value("same")) },
      {
        keep: async () => {},
        now: () => {
          throw fault;
        },
      },
    );
    await expect(judging).rejects.toBe(fault);
  });

  it("goes on when an answer came between the failures", async () => {
    const ok = answered(value("same"));
    const { judging } = await judged([failed, failed, ok, failed, failed, failed, ok, ok]);
    expect(judging).toEqual({ asked: 8, answered: 3, failed: 5 });
  });

  it("stops once every call of two groups failed, and says how many it did not make", async () => {
    const { judging, calls } = await judged(Array.from({ length: 9 }, () => failed));
    expect(calls).toBe(4);
    expect(judging).toEqual({ asked: 9, answered: 0, failed: 4 });
  });
});

const verdict = (fields: Partial<KeptRepeatedMistake> = {}): KeptRepeatedMistake => ({
  correctionId: "now@2",
  correctedAt: at,
  judgedAt: at,
  ...asking,
  verdict: "repeats",
  earlierIds: ["a@2"],
  mistake: "m",
  ...fields,
});

const verdictsFile = (root: string) =>
  resolve(root, ".lervo/state/knowledge/repeated-mistakes.json");
const keptIds = async (root: string) =>
  (
    JSON.parse(await readFile(verdictsFile(root), "utf8")) as { verdicts: KeptRepeatedMistake[] }
  ).verdicts.map(({ correctionId }) => correctionId);

describe("the kept verdicts on repeated mistakes (ADR-1060)", () => {
  it("replaces a verdict of the same asking, and never mixes two askings", async () => {
    const root = await folder();
    expect(await readRepeatedMistakeVerdicts(root, asking)).toEqual(new Map());
    const other = { ...asking, judge: { ...judge, model: "another" } };
    const elsewhere = { ...asking, judge: { ...judge, provider: "codex" as const } };
    const newer = { ...asking, questionVersion: asking.questionVersion + 1 };
    await keepRepeatedMistakeVerdicts(
      root,
      [verdict(), verdict({ ...other, verdict: "same_change" })],
      now,
    );
    await keepRepeatedMistakeVerdicts(root, [verdict({ verdict: "different" })], now);
    expect(await readRepeatedMistakeVerdicts(root, asking)).toEqual(
      new Map([["now@2", "different"]]),
    );
    expect(await readRepeatedMistakeVerdicts(root, other)).toEqual(
      new Map([["now@2", "same_change"]]),
    );
    expect(await readRepeatedMistakeVerdicts(root, newer)).toEqual(new Map());
    expect(await readRepeatedMistakeVerdicts(root, elsewhere)).toEqual(new Map());
    expect(await keptIds(root)).toHaveLength(2);
  });

  it("drops a verdict 90 days after its correction", async () => {
    const root = await folder();
    await keepRepeatedMistakeVerdicts(
      root,
      [verdict({ correctionId: "old@2", correctedAt: "2026-09-21T23:59:59.000Z" })],
      new Date("2026-12-01T00:00:00.000Z"),
    );
    await keepRepeatedMistakeVerdicts(root, [verdict()], now);
    expect([...(await readRepeatedMistakeVerdicts(root, asking)).keys()]).toEqual(["now@2"]);
  });

  it("keeps the verdicts of two runs that write at once", async () => {
    const root = await folder();
    const ids = Array.from({ length: 6 }, (_, n) => `now${n}@2`);
    await Promise.all(
      ids.map((correctionId) =>
        keepRepeatedMistakeVerdicts(root, [verdict({ correctionId })], now),
      ),
    );
    expect((await keptIds(root)).sort()).toEqual(ids);
  });

  it("keeps the 8,000 of the newest corrections, whatever order they came in", async () => {
    const root = await folder();
    const correctedAt = (n: number) => new Date(Date.parse(at) - n * 1_000).toISOString();
    const verdicts = Array.from({ length: 8_001 }, (_, n) =>
      verdict({ correctionId: `now${n}@2`, correctedAt: correctedAt(n) }),
    );
    await keepRepeatedMistakeVerdicts(root, verdicts, now);
    const ids = await keptIds(root);
    expect(ids).toHaveLength(8_000);
    expect([ids[0], ids.at(-1)]).toEqual(["now7999@2", "now0@2"]);
  });

  it("never reads a file it cannot understand as no verdicts, and leaves its bytes", async () => {
    const root = await folder();
    const path = verdictsFile(root);
    await mkdir(dirname(path), { recursive: true });
    for (const content of [
      "{",
      "{}",
      JSON.stringify({ schemaVersion: 1, verdicts: [verdict(), { correctionId: "x" }] }),
      JSON.stringify({ schemaVersion: 2, verdicts: [verdict()] }),
    ]) {
      await writeFile(path, content);
      const code = "repeated_mistake_verdicts_invalid";
      await expect(readRepeatedMistakeVerdicts(root, asking)).rejects.toMatchObject({ code });
      await expect(keepRepeatedMistakeVerdicts(root, [verdict()], now)).rejects.toMatchObject({
        code,
      });
      expect(await readFile(path, "utf8")).toBe(content);
    }
  });
});

describe("the words a work was sent back with (ADR-1060)", () => {
  const [item, review] = ["pli_".padEnd(28, "a"), "pli_".padEnd(28, "b")] as const;
  const correction: WorkCorrection = {
    itemId: item,
    revision: 4,
    title: "work",
    agentId: "agt_juno",
    byAgentId: "agt_nari",
    at,
    reviewIds: [review],
  };
  const minutes = (count: number) => new Date(Date.parse(at) + count * 60_000).toISOString();
  async function kept(exchanges: [string, number, string, Partial<WorkExchange>?][]) {
    const directory = resolve(await folder(), "words");
    let revision = 0;
    for (const [itemId, away, text, fields] of exchanges) {
      revision += 1;
      const exchange: WorkExchange = {
        revision,
        cause: null,
        by: { agentId: "agt_nari", workspaceId: "wsp_a" },
        at: minutes(away),
        text,
        ...fields,
      };
      await keepWorkWords([itemId], () => exchange, directory);
    }
    return sentBackReason(correction, directory);
  }

  it("takes a stated reason, also from the work's review, before nearer words of the turn", async () => {
    expect(
      await kept([
        [item, 0, "the turn's words"],
        [review, -5, "the reason", { reason: true }],
      ]),
    ).toBe("the reason");
    expect(
      await kept([
        [item, 4, "further"],
        [item, -2, "nearer"],
      ]),
    ).toBe("nearer");
  });

  it("takes no words of another agent, another exchange, a question, or an answer", async () => {
    expect(
      await kept([
        [item, 0, "noel", { by: { agentId: "agt_noel", workspaceId: "wsp_a" } }],
        [item, 15, "too late"],
        [item, -15, "too early"],
        [item, 0, "asked", { question: true }],
        [item, 0, "answered", { answer: true }],
        [item, 0, " "],
      ]),
    ).toBeNull();
    expect(await sentBackReason({ ...correction, byAgentId: null })).toBeNull();
  });
});
