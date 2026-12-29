import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  answerWrittenBreak,
  firstWrittenRecord,
  readWrittenRecord,
  updateWrittenRecord,
  writtenBreakState,
  type SpokenWrittenAnswer,
  type WrittenBreak,
  type WrittenLinePresence,
  type WrittenRecord,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  reviewWrittenAnswers,
  writtenAnswerPorts,
  type WrittenAnswerPorts,
} from "../src/written-answer-check.js";
import { git } from "./knowledge-store-fixture.js";

const RULE = "rule_aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "rule_bbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER_TEXT = "# Show codes\n\nShow a fixed code.";
const RULE_TEXT = "# Name values\n\nDo not embed literals in logic.";
const NOW = new Date("2026-12-27T10:00:00.000Z");
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let root = "";
beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-written-answer-"));
  await writeFile(resolve(root, "a.ts"), "wait(500);\n");
  await writeFile(resolve(root, "naming.md"), "A test may wait for a literal time.\n");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const told = (id: string): WrittenBreak => ({
  id,
  ruleId: RULE,
  rule: "Name values",
  ruleWords: "Do not embed literals",
  path: "a.ts",
  quote: "wait(500)",
  reason: "500 is a literal.",
  commit: "c".repeat(40),
  branch: "main",
  foundAt: NOW.toISOString(),
  deliveredAt: NOW.toISOString(),
  turnEndedAt: NOW.toISOString(),
});
const NOT_A_BREAK: SpokenWrittenAnswer = {
  kind: "not_a_break",
  words: "It is a test.",
  see: [],
  rules: [],
};

/** Records one told break for each answer, with that answer given. */
async function answered(answers: Record<string, SpokenWrittenAnswer>): Promise<void> {
  const record = Object.entries(answers).reduce(
    (current, [id, answer]) => answerWrittenBreak(current, id, answer, NOW).record,
    { ...firstWrittenRecord(root, "head", NOW), breaks: Object.keys(answers).map(told) },
  );
  await updateWrittenRecord(root, root, () => ({ record, result: undefined }), { waitMs: 1_000 });
}
const held = async () => (await readWrittenRecord(root, root))!.breaks;
const states = async () => (await held()).map(writtenBreakState);

const verdict = (value: string, words = "Do not embed literals") => ({
  status: "answered" as const,
  value: { schemaVersion: 1, reason: "Because.", words, verdict: value },
});

function ports(over: Partial<WrittenAnswerPorts> = {}, presence: WrittenLinePresence = "present") {
  const ask = vi.fn(async (_call: { request: unknown }) => verdict("no_break"));
  const openAsk = vi.fn(async () => ({
    judge: { provider: "claude" as const, model: "sonnet" },
    ask,
  }));
  const value = {
    lines: async () => ({
      presence: () => presence,
      lines: () => null,
      said: null,
      revisionText: () => null,
      writtenText: () => null,
      lineHistory: () => "unknown",
      root,
    }),
    rules: async () =>
      new Map([
        [RULE, { text: RULE_TEXT, documents: ["naming.md"] }],
        [OTHER, { text: OTHER_TEXT, documents: [] }],
      ]),
    standings: async () => () => "in_force",
    records: async () => null,
    openAsk,
    now: () => NOW,
    clock: () => performance.now(),
    ...over,
  } as unknown as WrittenAnswerPorts;
  return { ask, openAsk, value };
}
const review = (value: WrittenAnswerPorts) =>
  reviewWrittenAnswers(
    { evidenceRoot: root, executionRoot: root, provider: "claude", providerSessionId: "s" },
    value,
  );

describe("the review of what agents answered (ADR-1020)", () => {
  it("opens no provider call where no answer waits", async () => {
    const { value, openAsk } = ports();
    expect(await review(value)).toBe("nothing_waits");
    await answered({ b1: { kind: "later", item: "pli_1" } });
    expect(await review(value)).toBe("nothing_waits");
    expect(openAsk).not.toHaveBeenCalled();
  });

  it("gives the rule, its documents, the file, and the answer to one call, and keeps its verdict", async () => {
    await answered({
      b1: { ...NOT_A_BREAK, see: ["a.ts", "gone.ts"], rules: [OTHER, "rule_ended"] },
    });
    const { value, ask } = ports();
    expect(await review(value)).toBe("finished");
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]![0].request).toMatchObject({
      untrustedRule: RULE_TEXT,
      untrustedDocuments: [{ path: "naming.md", text: "A test may wait for a literal time.\n" }],
      untrustedFile: { path: "a.ts", text: "wait(500);\n", cut: false },
      untrustedShown: [{ path: "a.ts" }],
      untrustedOtherRules: [{ ruleId: OTHER, text: OTHER_TEXT }],
      notRead: ["gone.ts", "rule_ended"],
      untrustedAnswer: { kind: "not_a_break", words: "It is a test." },
    });
    expect(await states()).toEqual(["cleared"]);
  });

  it("gives the review the file of the branch that answers for the line, not the checkout's", async () => {
    await answered({ b1: NOT_A_BREAK });
    const lines = async () => ({
      presence: () => "present",
      lines: () => null,
      said: null,
      revisionText: () => "wait(500); // on its branch\n",
      writtenText: () => null,
      lineHistory: () => "unknown",
      root,
    });
    const { value, ask } = ports({ lines } as unknown as Partial<WrittenAnswerPorts>);
    await review(value);
    expect(ask.mock.calls[0]![0].request).toMatchObject({
      untrustedFile: { text: "wait(500); // on its branch\n" },
    });
  });

  it("shows the review of a corrected line where it stood in a long file, and in which commit", async () => {
    const correctedIn = "c".repeat(40);
    await answered({
      b1: { kind: "corrected", words: "It is named.", see: [], rules: [], correctedIn },
    });
    const filler = Array.from({ length: 4_000 }, (_, line) => `const a${line} = ${line};\n`).join(
      "",
    );
    const lines = async () => ({
      presence: () => "present",
      lines: () => null,
      said: null,
      revisionText: () => `${filler}wait(SETTLE_MS);\nend();\n${filler.replaceAll("a", "b")}`,
      writtenText: () => `${filler}wait(500);\nend();\n${filler.replaceAll("a", "b")}`,
      lineHistory: () => "never_stood",
      root,
    });
    const { value, ask } = ports({ lines } as unknown as Partial<WrittenAnswerPorts>);
    await review(value);
    expect(ask.mock.calls[0]![0].request).toMatchObject({
      untrustedFile: {
        text: expect.stringContaining("wait(SETTLE_MS);"),
        cut: true,
        inCommit: correctedIn,
        lineHistory: "never_stood",
      },
      untrustedPlace: { written: expect.stringContaining("wait(500);\nend();") },
      untrustedAnswer: { kind: "corrected", correctedIn },
    });
  });

  it("is told when the named commit has no such file", async () => {
    const correctedIn = "c".repeat(40);
    await answered({
      b1: { kind: "corrected", words: "It is removed.", see: [], rules: [], correctedIn },
    });
    const lines = async () => ({
      presence: () => "present",
      lines: () => null,
      said: null,
      revisionText: () => "",
      writtenText: () => "wait(500);\n",
      lineHistory: () => "stood",
      root,
    });
    const { value, ask } = ports({ lines } as unknown as Partial<WrittenAnswerPorts>);
    await review(value);
    expect(ask.mock.calls[0]![0].request).toMatchObject({
      untrustedFile: { text: "", absent: true, inCommit: correctedIn },
    });
  });

  it("is given a disputed line whose commit is on no branch any more", async () => {
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "chore: write");
    const commit = git(root, "rev-parse", "HEAD").trim();
    await writeFile(resolve(root, "a.ts"), "wait(SOON);\n");
    git(root, "commit", "--quiet", "--amend", "-am", "chore: write again");
    await answered({ b1: NOT_A_BREAK });
    const place = (item: WrittenBreak) => ({ ...item, commit, branch: null });
    const placed = (record: WrittenRecord | null) => ({
      record: { ...record!, breaks: record!.breaks.map(place) },
      result: undefined,
    });
    await updateWrittenRecord(root, root, placed, { waitMs: 1_000 });
    const { value, ask } = ports({ lines: writtenAnswerPorts.lines });
    expect(await review(value)).toBe("finished");
    expect(ask.mock.calls[0]![0].request).toMatchObject({
      untrustedFile: { text: "wait(500);\n" },
    });
    expect(await states()).toEqual(["cleared"]);
  });

  it("has a break the review upholds told once more", async () => {
    await answered({ b1: NOT_A_BREAK });
    const { value, ask } = ports();
    ask.mockResolvedValue(verdict("break"));
    await review(value);
    expect(await states()).toEqual(["reopened"]);
    expect((await held())[0]!.upheld).toMatchObject({ reason: "Because." });
  });

  it("asks nothing for a line that has gone, or a rule the owner ended", async () => {
    await answered({ b1: NOT_A_BREAK });
    const gone = ports({ now: () => later(1) }, "gone");
    await review(gone.value);
    expect(await states()).toEqual(["corrected_later"]);
    await answered({ b1: NOT_A_BREAK });
    const ended = ports({
      standings: (async () => () => "ended") as unknown as WrittenAnswerPorts["standings"],
    });
    await review(ended.value);
    expect(await states()).toEqual(["rule_ended"]);
    expect(gone.openAsk).not.toHaveBeenCalled();
    expect(ended.openAsk).not.toHaveBeenCalled();
  });

  it("reviews, and ends nothing, where nobody can read whether the rule stands", async () => {
    await answered({ b1: NOT_A_BREAK });
    const { value, ask } = ports({
      standings: (async () => () => "unknown") as unknown as WrittenAnswerPorts["standings"],
    });
    ask.mockResolvedValue(verdict("break"));
    await review(value);
    expect(ask).toHaveBeenCalledOnce();
    expect(await states()).toEqual(["reopened"]);
  });

  it("leaves an answer whose place cannot be read here waiting, with no try counted", async () => {
    await answered({ b1: NOT_A_BREAK });
    for (const presence of ["unknown", "not_looked"] as const) {
      const { value, openAsk } = ports({}, presence);
      await review(value);
      expect(openAsk).not.toHaveBeenCalled();
      expect((await held())[0]!.review).toEqual({ state: "waiting", attempts: 0 });
    }
  });

  it("tries an answer it could not decide once more, then calls it undecided", async () => {
    await answered({ b1: NOT_A_BREAK });
    const unread = ports({ rules: async () => Promise.reject(new Error("unread")) });
    await review(unread.value);
    expect((await held())[0]!.review).toEqual({ state: "waiting", attempts: 1 });
    const { value, ask } = ports();
    ask.mockRejectedValue(new Error("no call"));
    await review(value);
    expect((await held())[0]!.review).toEqual({ state: "done", attempts: 2, verdict: "unread" });
    expect(await states()).toEqual(["undecided"]);
    expect(await review(value)).toBe("nothing_waits");
  });

  it("tells a postponed break again once its record is closed or gone, and only then", async () => {
    const postponed = () =>
      answered({
        b1: { kind: "later", item: "pli_1" },
        b2: { kind: "later", item: "pli_2" },
        b3: { kind: "later", item: "pli_3" },
      });
    await postponed();
    const stands = vi.fn(
      async () =>
        new Map([
          ["pli_1", "closed" as const],
          ["pli_2", "open" as const],
          ["pli_3", "absent" as const],
        ]),
    );
    await review(ports({ records: stands, now: () => later(29) }).value);
    expect(stands).not.toHaveBeenCalled();
    await review(ports({ records: stands, now: () => later(30) }).value);
    expect(await states()).toEqual(["reopened", "postponed", "reopened"]);
    // A record just looked at is left alone until it is due again.
    await review(ports({ records: stands, now: () => later(59) }).value);
    expect(stands).toHaveBeenCalledOnce();
  });

  it("keeps postponed breaks and says so when their records cannot be read, and still reviews", async () => {
    const unread = async () => (await readWrittenRecord(root, root))!.postponedUnreadSince;
    for (const records of [async () => null, async () => Promise.reject(new Error("unread"))]) {
      await answered({ b1: { kind: "later", item: "pli_1" }, b2: NOT_A_BREAK });
      expect(await unread()).toBeUndefined();
      const { value, ask } = ports({ records, now: () => later(30) });
      expect(await review(value)).toBe("finished");
      expect(ask).toHaveBeenCalledOnce();
      expect((await states())[0]).toBe("postponed");
      expect(await unread()).toBe(later(30).toISOString());
    }
    const records = async () => new Map([["pli_1", "open" as const]]);
    await review(ports({ records, now: () => later(31) }).value);
    expect(await unread()).toBeUndefined();
  });

  it("stops saying records were not read once no postponed break is left to look at", async () => {
    await answered({ b1: { kind: "later", item: "pli_1" } });
    await review(ports({ records: async () => null, now: () => later(30) }).value);
    const corrected = (record: WrittenRecord | null) => ({
      record: record && {
        ...record,
        breaks: record.breaks.map((item) => ({ ...item, goneAt: later(31).toISOString() })),
      },
      result: undefined,
    });
    await updateWrittenRecord(root, root, corrected, { waitMs: 1_000 });
    const records = vi.fn(async () => null);
    await review(ports({ records, now: () => later(32) }).value);
    expect(records).not.toHaveBeenCalled();
    expect(await readWrittenRecord(root, root)).not.toHaveProperty("postponedUnreadSince");
    expect(await states()).toEqual(["corrected_later"]);
  });

  it("fails after its reviews when the look at postponed breaks could not be kept", async () => {
    await answered({ b1: { kind: "later", item: "pli_1" }, b2: NOT_A_BREAK });
    const now = vi
      .fn(() => later(30))
      .mockImplementationOnce(() => {
        throw new Error("not kept");
      });
    const { value, ask } = ports({ now });
    await expect(review(value)).rejects.toThrow("not kept");
    expect(ask).toHaveBeenCalledOnce();
    expect(await states()).toEqual(["postponed", "cleared"]);
  });
});
