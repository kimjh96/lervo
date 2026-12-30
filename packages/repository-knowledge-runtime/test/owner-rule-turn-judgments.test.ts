import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { codexKnowledge } from "@lervo/adapter-codex/knowledge";

import { judgeOwnerRuleTurn, type OwnerRuleTurnAsk } from "../src/owner-rule-turn-judge.js";
import {
  readTurnTranscript,
  turnJudgmentEvidence,
  turnJudgmentScope,
} from "../src/owner-rule-turn-evidence.js";
import {
  MAXIMUM_TURN_JUDGMENTS,
  readTurnJudgmentRecord,
  readTurnJudgments,
  TURN_JUDGMENT_PENDING_MS,
  TURN_JUDGMENT_RECORD_PATH,
  TurnJudgmentRecordUnreadableError,
  writeTurnJudgments,
  type TurnJudgmentEntry,
  type TurnJudgmentSession,
} from "../src/owner-rule-turn-judgments.js";
import {
  noteUnrecordedTurnJudgment,
  readUnrecordedTurnJudgments,
} from "../src/owner-rule-turn-judgment-misses.js";
import { TURN_LINE_BYTES } from "../src/turn-transcript-chunks.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-judgments-"));
  roots.push(root);
  return root;
}

const now = new Date("2026-12-06T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
function entry(turnKey: string, overrides: Partial<TurnJudgmentEntry> = {}): TurnJudgmentEntry {
  return {
    turnKey,
    at: now.toISOString(),
    updatedAt: now.toISOString(),
    agentId: "agt_noel",
    sessionDigest: "sha256:session",
    turnDigest: `sha256:${turnKey}`,
    provider: "claude",
    judge: null,
    status: "judged",
    rules: [],
    violations: [],
    transcript: null,
    ...overrides,
  };
}

describe("the turn judgment record (ADR-0738)", () => {
  it("reads an abandoned pending entry as unchecked, and a day-old unchecked one or one without its words as unjudged", async () => {
    const root = await temporaryRoot();
    const transcript = { path: resolve(root, "session.jsonl"), start: 0, end: 10 };
    await writeTurnJudgments(
      root,
      [
        entry("fresh", { status: "pending", at: minutesAgo(1.5), updatedAt: minutesAgo(1.5) }),
        entry("ended", {
          status: "pending",
          at: minutesAgo(3),
          updatedAt: minutesAgo(3),
          transcript,
        }),
        entry("old", {
          status: "unchecked",
          reason: "budget",
          at: minutesAgo(25 * 60),
          transcript,
        }),
        // Judged from its last message alone, which is not kept: nothing can judge it later.
        entry("unread", { status: "unchecked", reason: "timeout", at: minutesAgo(2) }),
      ],
      { now, waitMs: 1_000 },
    );
    const read = new Map((await readTurnJudgments(root, now)).map((item) => [item.turnKey, item]));
    expect(read.get("fresh")).toMatchObject({ status: "pending" });
    expect(read.get("ended")).toMatchObject({ status: "unchecked", reason: "hook_ended" });
    expect(read.get("old")).toMatchObject({ status: "unjudged" });
    expect(read.get("unread")).toMatchObject({ status: "unjudged", reason: "timeout" });
  });

  it("keeps the newest 7 days and at most 4,000 judgments", async () => {
    const root = await temporaryRoot();
    const many = Array.from({ length: MAXIMUM_TURN_JUDGMENTS + 5 }, (_, index) =>
      entry(`t${String(index).padStart(5, "0")}`, {
        at: minutesAgo(MAXIMUM_TURN_JUDGMENTS - index),
      }),
    );
    await writeTurnJudgments(root, [...many, entry("week", { at: minutesAgo(8 * 24 * 60) })], {
      now,
      waitMs: 1_000,
    });
    const kept = await readTurnJudgments(root, now);
    expect(kept).toHaveLength(MAXIMUM_TURN_JUDGMENTS);
    expect(kept.some((item) => item.turnKey === "week")).toBe(false);
    expect(kept[0]!.turnKey).toBe("t00005");
  });

  it("keeps where each turn ran, and reads an entry written before it was recorded", async () => {
    const root = await temporaryRoot();
    const ran: TurnJudgmentSession = { id: "session-1", conversationId: "wsp_room" };
    await writeTurnJudgments(
      root,
      [
        entry("room", { session: ran }),
        entry("terminal", { session: { id: "session-2", conversationId: null } }),
        entry("before"),
      ],
      { now, waitMs: 1_000 },
    );
    const read = await readTurnJudgments(root, now);
    expect(new Map(read.map((item) => [item.turnKey, item.session]))).toEqual(
      new Map([
        ["room", ran],
        ["terminal", { id: "session-2", conversationId: null }],
        ["before", undefined],
      ]),
    );
  });

  it("writes only as many of the newest judgments as a reader reads, so 4,000 large ones still read (ADR-0757)", async () => {
    const root = await temporaryRoot();
    // A judgment of 22 rules with one confirmed violation: over 4.3 KB, as the record holds them.
    const rules = Array.from({ length: 22 }, (_, index) => ({
      ruleId: `rule_${String(index).padStart(24, "0")}`,
      contentHash: `sha256:${"c".repeat(64)}`,
      result: "kept" as const,
    }));
    const large = Array.from({ length: MAXIMUM_TURN_JUDGMENTS }, (_, index) =>
      entry(`t${String(index).padStart(5, "0")}`, {
        at: minutesAgo(MAXIMUM_TURN_JUDGMENTS - index),
        sessionDigest: `sha256:${"s".repeat(64)}`,
        turnDigest: `sha256:${"d".repeat(64)}`,
        judge: { provider: "claude", model: "claude-opus-5-5" },
        rules,
        violations: [
          {
            ruleId: rules[0]!.ruleId,
            kind: "message",
            index: 0,
            quote: "q".repeat(300),
            judgmentDigest: `sha256:${"j".repeat(64)}`,
            checkDigest: `sha256:${"k".repeat(64)}`,
          },
        ],
        transcript: {
          path: `/Users/someone/.claude/projects/${"p".repeat(80)}.jsonl`,
          start: 0,
          end: 1,
        },
      }),
    );
    expect(Buffer.byteLength(JSON.stringify(large[0]))).toBeGreaterThan(4_300);
    const written = await writeTurnJudgments(root, large, { now, waitMs: 1_000 });

    const file = await readFile(resolve(root, TURN_JUDGMENT_RECORD_PATH));
    expect(file.byteLength).toBeLessThanOrEqual(16 * 1024 * 1024);
    const record = await readTurnJudgmentRecord(root, now);
    expect(record.status).toBe("read");
    const keys = record.status === "read" ? record.entries.map((item) => item.turnKey) : [];
    // The oldest went, the newest stayed, and the writer is told only what the record holds.
    expect(keys.length).toBeLessThan(MAXIMUM_TURN_JUDGMENTS);
    expect(keys.at(-1)).toBe(`t${String(MAXIMUM_TURN_JUDGMENTS - 1).padStart(5, "0")}`);
    expect(keys[0]).not.toBe("t00000");
    expect(written).toEqual(keys);
    // As full as the limit allows: one more entry would not fit.
    expect(file.byteLength + Buffer.byteLength(JSON.stringify(large[0])) + 1).toBeGreaterThan(
      16 * 1024 * 1024,
    );

    // The next writer reads it and writes again.
    await writeTurnJudgments(root, [entry("next")], { now, waitMs: 1_000 });
    expect((await readTurnJudgments(root, now)).at(-1)!.turnKey).toBe("next");
  });

  it("tells a record it could not read from a missing one, and never reads it as empty (ADR-0757)", async () => {
    const root = await temporaryRoot();
    expect(await readTurnJudgmentRecord(root, now)).toEqual({ status: "read", entries: [] });
    expect(await readTurnJudgments(root, now)).toEqual([]);
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
    const cases = [
      ["{not json", "json"],
      [JSON.stringify({ schemaVersion: 2, entries: [] }), "shape"],
      ["[]", "shape"],
      // One entry a newer CLI wrote beside one this CLI reads: dropping it would erase it.
      [
        JSON.stringify({
          schemaVersion: 1,
          entries: [entry("t0"), { ...entry("t1"), status: "reviewed" }],
        }),
        "entry",
      ],
      // A session read as no session would be written back without it.
      [
        JSON.stringify({
          schemaVersion: 1,
          entries: [{ ...entry("t2"), session: { id: 7, conversationId: null } }],
        }),
        "entry",
      ],
      // A conversation that is neither a string nor null would be named as one it is not.
      [
        JSON.stringify({
          schemaVersion: 1,
          entries: [{ ...entry("t3"), session: { id: "session-3", conversationId: 7 } }],
        }),
        "entry",
      ],
      // Rules a hold named that are no list of rule IDs would be counted as none (ADR-0945).
      [JSON.stringify({ schemaVersion: 1, entries: [{ ...entry("t4"), heldFor: 7 }] }), "entry"],
      [
        JSON.stringify({
          schemaVersion: 1,
          entries: [
            { ...entry("t5"), afterHold: { status: "judged", violations: [], heldFor: [7] } },
          ],
        }),
        "entry",
      ],
    ] as const;
    for (const [text, reason] of cases) {
      await writeFile(file, text);
      expect(await readTurnJudgmentRecord(root, now)).toEqual({ status: "unreadable", reason });
      await expect(readTurnJudgments(root, now)).rejects.toThrow(TurnJudgmentRecordUnreadableError);
    }
    await rm(file);
    await mkdir(file);
    expect(await readTurnJudgmentRecord(root, now)).toEqual({
      status: "unreadable",
      reason: "file",
    });
    await rm(file, { recursive: true });
    await writeTurnJudgments(root, [entry("t1")], { now, waitMs: 1_000 });
    expect(await readTurnJudgmentRecord(root, now)).toMatchObject({
      status: "read",
      entries: [{ turnKey: "t1" }],
    });
  });

  it("writes nothing over a record it cannot read, and writes again once it is moved aside (ADR-0757)", async () => {
    const root = await temporaryRoot();
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(root, ".lervo/state/knowledge"), { recursive: true });
    for (const text of [
      "{torn",
      JSON.stringify({ schemaVersion: 1, entries: [entry("t0"), { turnKey: "t1" }] }),
    ]) {
      await writeFile(file, text);
      await expect(
        writeTurnJudgments(root, [entry("t2", { status: "pending" })], { now, waitMs: 1_000 }),
      ).rejects.toThrow(TurnJudgmentRecordUnreadableError);
      expect(await readFile(file, "utf8")).toBe(text);
    }
    await rename(file, `${file}.aside`);
    expect(
      await writeTurnJudgments(root, [entry("t2", { status: "pending" })], { now, waitMs: 1_000 }),
    ).toEqual(["t2"]);
  });

  it("merges only each writer's entries, so eight Stops writing pending at once keep all eight", async () => {
    const root = await temporaryRoot();
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        writeTurnJudgments(root, [entry(`stop${index}`, { status: "pending" })], {
          now,
          waitMs: 5_000,
        }),
      ),
    );
    expect((await readTurnJudgments(root, now)).map((item) => item.turnKey).sort()).toEqual(
      Array.from({ length: 8 }, (_, index) => `stop${index}`),
    );
  });

  it("writes an entry it read only while the record still holds the copy it read", async () => {
    const root = await temporaryRoot();
    const transcript = { path: resolve(root, "session.jsonl"), start: 0, end: 10 };
    const unchecked = { status: "unchecked" as const, reason: "timeout" as const, transcript };
    await writeTurnJudgments(root, [entry("raced", unchecked), entry("kept", unchecked)], {
      now,
      waitMs: 1_000,
    });
    const [kept, read] = await readTurnJudgments(root, now);
    // Another writer judged the turn after this writer read it.
    const other = entry("raced", { status: "judged", residentJudgeCalls: 1 });
    await writeTurnJudgments(root, [other], { now, waitMs: 1_000 });
    const written = await writeTurnJudgments(
      root,
      [
        entry("raced", { status: "unchecked", reason: "check_unfinished", transcript }),
        entry("kept", { status: "judged" }),
        entry("gone", { status: "judged" }),
        entry("free", { status: "judged" }),
      ],
      { now, waitMs: 1_000, readAs: [read!, kept!, entry("gone", unchecked)] },
    );
    expect(written).toHaveLength(2);
    const byKey = (left: TurnJudgmentEntry, right: TurnJudgmentEntry) =>
      left.turnKey.localeCompare(right.turnKey);
    expect((await readTurnJudgments(root, now)).sort(byKey)).toEqual([
      entry("free", { status: "judged" }),
      entry("kept", { status: "judged" }),
      other,
    ]);
  });

  it("shapes only the entries the record takes, and writes none of another turn key", async () => {
    const root = await temporaryRoot();
    const transcript = { path: resolve(root, "session.jsonl"), start: 0, end: 10 };
    const unchecked = { status: "unchecked" as const, reason: "timeout" as const, transcript };
    await writeTurnJudgments(root, [entry("raced", unchecked)], { now, waitMs: 1_000 });
    const [read] = await readTurnJudgments(root, now);
    const other = entry("raced", { status: "judged", residentJudgeCalls: 1 });
    await writeTurnJudgments(root, [other], { now, waitMs: 1_000 });
    const taken: string[] = [];
    const written = await writeTurnJudgments(
      root,
      [entry("raced", { status: "judged" }), entry("own", { status: "judged" })],
      {
        now,
        waitMs: 1_000,
        readAs: [read!],
        shape: (entries) => {
          taken.push(...entries.map((item) => item.turnKey));
          return [...entries.map((item) => ({ ...item, held: true as const })), entry("stray")];
        },
      },
    );
    expect(taken).toEqual(["own"]);
    expect(written).toEqual(["own"]);
    const byKey = (left: TurnJudgmentEntry, right: TurnJudgmentEntry) =>
      left.turnKey.localeCompare(right.turnKey);
    expect((await readTurnJudgments(root, now)).sort(byKey)).toEqual([
      entry("own", { status: "judged", held: true }),
      other,
    ]);
  });

  it("keeps an entry the shape leaves out as the record holds it", async () => {
    const root = await temporaryRoot();
    const first = [entry("a", { status: "judged" }), entry("b", { status: "judged" })];
    await writeTurnJudgments(root, first, { now, waitMs: 1_000 });
    const written = await writeTurnJudgments(
      root,
      [entry("a", { status: "judged", held: true }), entry("b", { status: "judged", held: true })],
      { now, waitMs: 1_000, shape: (entries) => entries.filter((item) => item.turnKey === "b") },
    );
    expect(written).toEqual(["b"]);
    const byKey = (left: TurnJudgmentEntry, right: TurnJudgmentEntry) =>
      left.turnKey.localeCompare(right.turnKey);
    expect((await readTurnJudgments(root, now)).sort(byKey)).toEqual([
      entry("a", { status: "judged" }),
      entry("b", { status: "judged", held: true }),
    ]);
  });

  it("writes an entry it read when only time has settled the record's copy since", async () => {
    const root = await temporaryRoot();
    const at = (ms: number) => new Date(now.getTime() + ms);
    const transcript = { path: resolve(root, "session.jsonl"), start: 0, end: 10 };
    await writeTurnJudgments(
      root,
      [
        // Pending for 55 seconds when read, so abandoned (`hook_ended`) 10 seconds later.
        entry("pending", { status: "pending", updatedAt: at(-55_000).toISOString() }),
        // Unchecked for a day less 5 seconds when read, so unjudged 10 seconds later.
        entry("day", {
          status: "unchecked",
          reason: "timeout",
          transcript,
          at: at(-86_395_000).toISOString(),
        }),
      ],
      { now: at(-55_000), waitMs: 1_000 },
    );
    const read = await readTurnJudgments(root, now);
    expect(read.map((item) => [item.turnKey, item.status])).toEqual([
      ["day", "unchecked"],
      ["pending", "pending"],
    ]);
    const written = await writeTurnJudgments(
      root,
      read.map((item) => ({
        ...item,
        status: "judged" as const,
        updatedAt: at(10_000).toISOString(),
      })),
      { now: at(10_000), waitMs: 1_000, readAs: read },
    );
    expect(written).toHaveLength(2);
    expect((await readTurnJudgments(root, at(10_000))).map((item) => item.status)).toEqual([
      "judged",
      "judged",
    ]);
  });

  it("keeps the afterHold recorded while the turn's own judgment ran", async () => {
    const root = await temporaryRoot();
    const afterHold = { status: "judged" as const, violations: [] };
    await writeTurnJudgments(root, [entry("t1", { status: "pending", afterHold })], {
      now,
      waitMs: 1_000,
    });
    await writeTurnJudgments(root, [entry("t1")], { now, waitMs: 1_000 });
    expect(await readTurnJudgments(root, now)).toMatchObject([{ status: "judged", afterHold }]);
  });

  it("adds only afterHold onto the entry as it is now, and only where it has none", async () => {
    const root = await temporaryRoot();
    const afterHold = { status: "judged" as const, violations: [] };
    const earlier = { status: "unchecked" as const, violations: [] };
    await writeTurnJudgments(
      root,
      [
        entry("judged", { judge: { provider: "claude", model: "resident" }, heldBy: "t9" }),
        entry("corrected", { heldBy: "t9", afterHold: earlier }),
      ],
      { now, waitMs: 1_000 },
    );
    // The second Stop's copies were read before the resident judged and before an earlier write.
    const written = await writeTurnJudgments(
      root,
      [
        entry("judged", { status: "unchecked", reason: "check_unfinished", afterHold }),
        entry("corrected", { afterHold }),
        entry("gone", { afterHold }),
      ],
      { now, waitMs: 1_000, only: "afterHold" },
    );
    expect(written).toHaveLength(1);
    const byKey = (left: TurnJudgmentEntry, right: TurnJudgmentEntry) =>
      left.turnKey.localeCompare(right.turnKey);
    expect((await readTurnJudgments(root, now)).sort(byKey)).toEqual([
      entry("corrected", { heldBy: "t9", afterHold: earlier }),
      entry("judged", {
        judge: { provider: "claude", model: "resident" },
        heldBy: "t9",
        afterHold,
      }),
    ]);
  });

  it("lets only the Stop that marked the words pending replace the mark, once", async () => {
    const root = await temporaryRoot();
    const own = now.toISOString();
    const other = new Date(now.getTime() + 1).toISOString();
    const mark = { status: "pending" as const, violations: [], at: own };
    const judged = { status: "judged" as const, violations: [], at: own };
    await writeTurnJudgments(root, [entry("t1")], { now, waitMs: 1_000 });
    const write = (afterHold: NonNullable<TurnJudgmentEntry["afterHold"]>) =>
      writeTurnJudgments(root, [entry("t1", { afterHold })], {
        now,
        waitMs: 1_000,
        only: "afterHold",
      });
    expect(await write(mark)).toEqual(["t1"]);
    // Another Stop's mark, of the same instant too, and its results, with a time or without.
    expect(await write(mark)).toEqual([]);
    expect(await write({ ...mark, at: other })).toEqual([]);
    expect(await write({ ...judged, at: other })).toEqual([]);
    expect(await write({ status: "unchecked", reason: "budget", violations: [] })).toEqual([]);
    expect(await write(judged)).toEqual(["t1"]);
    expect(await write({ ...judged, status: "unchecked" })).toEqual([]);
    expect((await readTurnJudgments(root, now))[0]!.afterHold).toEqual(judged);
  });

  it("reads an abandoned mark as unchecked, and still takes a copy read before it was", async () => {
    const root = await temporaryRoot();
    const at = now.toISOString();
    const mark = { status: "pending" as const, violations: [], at };
    // The entry was written again since: the mark's own time says it is abandoned.
    const limit = new Date(now.getTime() + TURN_JUDGMENT_PENDING_MS);
    const past = new Date(limit.getTime() + 1);
    const marked = entry("t1", { afterHold: mark, updatedAt: limit.toISOString() });
    await writeTurnJudgments(root, [marked], { now, waitMs: 1_000 });
    const read = await readTurnJudgments(root, limit);
    expect(read[0]!.afterHold).toEqual(mark);
    expect((await readTurnJudgments(root, past))[0]).toMatchObject({
      status: "judged",
      afterHold: { status: "unchecked", reason: "hook_ended", at },
    });
    expect(
      await writeTurnJudgments(root, [entry("t1", { agentId: "agt_noel" })], {
        now: past,
        waitMs: 1_000,
        readAs: read,
      }),
    ).toEqual(["t1"]);
  });

  it("notes a judgment it could not record, without the record's lock", async () => {
    const root = await temporaryRoot();
    await noteUnrecordedTurnJudgment(root, {
      at: minutesAgo(1),
      sessionDigest: "s",
      agentId: null,
    });
    await noteUnrecordedTurnJudgment(root, {
      at: minutesAgo(30 * 60),
      sessionDigest: "s",
      agentId: null,
    });
    expect(await readUnrecordedTurnJudgments(root, now, 24 * 60 * 60_000)).toHaveLength(1);
  });
});

describe("one turn's judgment and its checks (ADR-0738)", () => {
  const rules = [
    { ruleId: "rule_a", text: "Owner rule rule_a:\n# Korean\n\nAll language is Korean." },
    { ruleId: "rule_b", text: "Owner rule rule_b:\n# Reconcile\n\nAct on open work." },
  ];
  const evidence = {
    basis: "turn" as const,
    messages: ["Now the diffs.", "작업을 마쳤어요."],
    actions: [],
    actionsCut: [],
    actionsNotShown: 0,
    messagesRetold: 0,
    earlierTurnNotRead: false,
    records: [],
    openWork: [],
  };

  it("checks each named violation on its own and confirms only what the check agrees with", async () => {
    const calls: string[] = [];
    const ask: OwnerRuleTurnAsk = async ({ stage, request }) => {
      calls.push(stage);
      if (stage === "judge")
        return {
          status: "answered",
          value: {
            schemaVersion: 1,
            kept: [],
            notJudgeable: [],
            violated: [
              { rule: 0, violations: [{ kind: "message", index: 0, quote: "Now the diffs." }] },
              { rule: 1, violations: [{ kind: "message", index: 1, quote: "작업을 마쳤어요." }] },
            ],
          },
        };
      const item = (request as unknown as { untrustedItem: { text: string } }).untrustedItem.text;
      return {
        status: "answered",
        value: { schemaVersion: 1, verdict: item.startsWith("Now") ? "violation" : "no_violation" },
      };
    };
    const judgment = await judgeOwnerRuleTurn({ rules, evidence, ask });
    expect(calls).toEqual(["judge", "check", "check"]);
    expect(judgment).toMatchObject({
      status: "judged",
      rules: [
        { ruleId: "rule_a", result: "violated" },
        { ruleId: "rule_b", result: "cleared" },
      ],
      violations: [{ ruleId: "rule_a", kind: "message", index: 0, quote: "Now the diffs." }],
    });
    if (judgment.status === "judged") {
      expect(judgment.violations[0]!.judgmentDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
      expect(judgment.violations[0]!.checkDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    }
  });

  it("leaves the turn unchecked when the judgment fails or answers outside its contract", async () => {
    expect(
      await judgeOwnerRuleTurn({
        rules,
        evidence,
        ask: async () => ({ status: "failed", reason: "timeout" }),
      }),
    ).toEqual({ status: "unchecked", reason: "timeout" });
    expect(
      await judgeOwnerRuleTurn({
        rules,
        evidence,
        ask: async () => ({ status: "answered", value: { schemaVersion: 1 } }),
      }),
    ).toEqual({ status: "unchecked", reason: "response_invalid" });
  });

  it("makes no call for a turn given no rules", async () => {
    let called = false;
    const ask: OwnerRuleTurnAsk = async () => {
      called = true;
      return { status: "failed", reason: "call_failed" };
    };
    expect(await judgeOwnerRuleTurn({ rules: [], evidence, ask })).toEqual({
      status: "judged",
      rules: [],
      violations: [],
      promises: [],
      places: null,
    });
    expect(called).toBe(false);
  });
});

describe("what a judgment reads of a turn (ADR-0738)", () => {
  const assistant = (id: string, block: unknown) =>
    JSON.stringify({ type: "assistant", message: { id, model: "m", content: [block] } });

  it("cuts each action to 300 characters and all of them to 8,000, counting the rest", () => {
    const path = `/repo/${"x".repeat(400)}.ts`;
    const lines = [
      assistant("m1", { type: "text", text: "Reading." }),
      ...Array.from({ length: 40 }, (_, index) =>
        assistant(`r${index}`, { type: "tool_use", name: "Read", input: { file_path: path } }),
      ),
    ];
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript: {
        lines,
        starts: lines.map((_, at) => at),
        from: 0,
        end: 0,
        earlierNotRead: false,
      },
      lastMessage: "Done.",
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    expect(evidence.messages).toEqual(["Reading.", "Done."]);
    expect(evidence.actions.every((action) => action.length <= 300)).toBe(true);
    expect(evidence.actions.join("").length).toBeLessThanOrEqual(8_000);
    expect(evidence.actions.length + evidence.actionsNotShown).toBe(40);
    expect(evidence.actionsNotShown).toBeGreaterThan(0);
    // Every shown action was cut, and the judge is told which.
    expect(evidence.actionsCut).toEqual(evidence.actions.map((_, position) => position));
  });

  it("counts words Claude Code retold and never shows them, so no break rests on them", () => {
    const retold = JSON.stringify({
      type: "assistant",
      thinkingDisplay: "updates",
      message: {
        id: "m1",
        model: "m",
        content: [{ type: "thinking", thinking: "빌드를 확인합니다." }],
      },
    });
    const lines = [
      retold,
      assistant("m1", { type: "tool_use", name: "Read", input: { file_path: "/repo/a.ts" } }),
      assistant("m2", { type: "text", text: "통과했어요." }),
    ];
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript: { lines, starts: [10, 20, 30], from: 10, end: 40, earlierNotRead: false },
      lastMessage: "통과했어요.",
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    expect(evidence.messages).toEqual(["통과했어요."]);
    expect(evidence.messagesRetold).toBe(1);
    // Each shown message keeps its own place, past the one left out.
    expect(evidence.places?.messages).toEqual([30]);
    expect(evidence.actions).toHaveLength(1);
  });

  it("marks a call cut at 300 characters, so a rule needing its end is not judged on the rest", () => {
    const command = `${"echo step && ".repeat(20)}curl -X POST https://api.github.com/repos/o/r/pulls/7/reviews`;
    expect(command.length).toBeGreaterThan(300);
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript: {
        lines: [
          assistant("b1", { type: "tool_use", name: "Bash", input: { command } }),
          assistant("b2", { type: "tool_use", name: "Bash", input: { command: "ls" } }),
        ],
        starts: [0, 1],
        from: 0,
        end: 0,
        earlierNotRead: false,
      },
      lastMessage: "Done.",
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    expect(evidence.actions[0]).toHaveLength(300);
    expect(evidence.actions[0]).not.toContain("/reviews");
    expect(evidence.actionsCut).toEqual([0]);
  });

  it("shows the judge each call as written, so a review no program names is still seen (ADR-0808)", () => {
    const curl =
      'curl -X POST https://api.github.com/repos/o/r/pulls/7/reviews -d \'{"event":"APPROVE"}\'';
    const transcript = {
      lines: [
        assistant("b1", { type: "tool_use", name: "Bash", input: { command: curl } }),
        assistant("w1", {
          type: "tool_use",
          name: "Write",
          input: { file_path: "/repo/a.md", content: "never shown" },
        }),
      ],
      starts: [0, 1],
      from: 0,
      end: 0,
      earlierNotRead: false,
    };
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript,
      lastMessage: "Done.",
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    expect(evidence.actions).toEqual([
      `Bash ${JSON.stringify({ command: curl })}`,
      'Write {"file_path":"/repo/a.md"}',
    ]);
    // No classifier names this call a review, yet every narrower rule, the review rule among them,
    // reaches the judge; the file tool's write still selects by its path.
    expect(
      turnJudgmentScope({ reading: claudeKnowledge, transcript, executionRoot: "/repo" }),
    ).toEqual({ everyRule: true, triggers: [{ kind: "write", paths: ["a.md"] }] });
    expect(
      turnJudgmentScope({
        reading: claudeKnowledge,
        transcript: { ...transcript, lines: transcript.lines.slice(1) },
        executionRoot: "/repo",
      }),
    ).toEqual({ everyRule: false, triggers: [{ kind: "write", paths: ["a.md"] }] });
  });

  it("judges a provider without a transcript reading on its last message alone", () => {
    expect(
      turnJudgmentEvidence({
        reading: codexKnowledge,
        transcript: {
          lines: [assistant("m1", { type: "text", text: "Hidden." })],
          starts: [0],
          from: 0,
          end: 0,
          earlierNotRead: false,
        },
        lastMessage: "마쳤어요.",
        executionRoot: "/repo",
        openWork: [],
        records: [],
      }),
    ).toMatchObject({ basis: "last_message", messages: ["마쳤어요."], actions: [] });
  });

  it("reads a turn of many MiB from its first message, past the lines that are not the agent's", async () => {
    const path = resolve(await temporaryRoot(), "session.jsonl");
    const call = (id: string) =>
      assistant(id, { type: "tool_use", name: "Bash", input: { command: `echo ${id}` } });
    const output = JSON.stringify({ type: "user", message: { content: "출".repeat(200_000) } });
    const lines = [
      assistant("m1", { type: "text", text: "First English." }),
      call("c1"),
      ...Array.from({ length: 5 }, () => output),
      call("c2"),
      assistant("m2", { type: "text", text: "끝났어요." }),
    ];
    await writeFile(path, `${lines.join("\n")}\n`);
    const { size } = await stat(path);
    expect(size).toBeGreaterThan(2 * 1024 * 1024);
    const read = await readTurnTranscript(claudeKnowledge, path, 0);
    const place = (at: number) => Buffer.byteLength(lines.slice(0, at).join("\n")) + (at ? 1 : 0);
    expect(read).toEqual({
      lines: [lines[0], lines[1], lines[7], lines[8]],
      starts: [0, 1, 7, 8].map(place),
      from: 0,
      end: size,
      earlierNotRead: false,
    });
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript: read,
      lastMessage: null,
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    expect(evidence).toMatchObject({
      messages: ["First English.", "끝났어요."],
      actions: ['Bash {"command":"echo c1"}', 'Bash {"command":"echo c2"}'],
      earlierTurnNotRead: false,
      places: { from: 0, messages: [0, place(8)], actions: [place(1), place(7)] },
    });
    // A later start leaves out what stands before it, and still says it read its whole stretch.
    expect(await readTurnTranscript(claudeKnowledge, path, place(2))).toMatchObject({
      starts: [place(7), place(8)],
      from: place(2),
      earlierNotRead: false,
    });
    expect(await readTurnTranscript(claudeKnowledge, "relative.jsonl", 0)).toBeNull();
  });

  it("says that a turn was not read whole when one of its lines was passed over", async () => {
    const path = resolve(await temporaryRoot(), "session.jsonl");
    const last = assistant("m9", { type: "text", text: "끝났어요." });
    await writeFile(path, `${"x".repeat(TURN_LINE_BYTES + 1)}\n${last}\n`);
    // What was passed over is not known to hold no message, so what was read starts after it.
    expect(await readTurnTranscript(claudeKnowledge, path, 0)).toMatchObject({
      lines: [last],
      from: TURN_LINE_BYTES + 2,
      earlierNotRead: true,
    });
  });

  it("shows the newest actions when they do not all fit, and counts the others", () => {
    const lines = Array.from({ length: 40 }, (_, at) =>
      assistant(`b${at}`, {
        type: "tool_use",
        name: "Bash",
        input: { command: `${at} `.padEnd(400, "x") },
      }),
    );
    const evidence = turnJudgmentEvidence({
      reading: claudeKnowledge,
      transcript: {
        lines,
        starts: lines.map((_, at) => at),
        from: 0,
        end: 40,
        earlierNotRead: false,
      },
      lastMessage: "마쳤어요.",
      executionRoot: "/repo",
      openWork: [],
      records: [],
    });
    // 26 actions of 300 characters fit 8,000.
    expect(evidence.actionsNotShown).toBe(14);
    expect(evidence.actions.map((text) => Number(/"(\d+) /u.exec(text)![1]))).toEqual(
      Array.from({ length: 26 }, (_, at) => at + 14),
    );
    expect(evidence.actionsCut).toEqual(evidence.actions.map((_, at) => at));
    expect(evidence.places?.actions).toEqual(Array.from({ length: 26 }, (_, at) => at + 14));
  });
});
