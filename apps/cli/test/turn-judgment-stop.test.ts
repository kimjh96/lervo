import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import {
  readTurnJudgments,
  readTurnTranscript,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
  TURN_TRANSCRIPT_BYTES,
  writeTurnJudgments,
} from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentStopPorts } from "../src/turn-judgment-ports.js";
import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import {
  judgeWholeTurn,
  turnJudgmentAtStop,
  TURN_JUDGMENT_HANDLER_LIMIT_MS,
} from "../src/turn-judgment-stop.js";
import { ownerRuleViolatedItems } from "../src/turn-judgment-attention.js";
import { ruleViolationsReport } from "../src/knowledge-rule-violations-command.js";
import { uncheckedCorrections } from "../src/turn-judgment-correction.js";

import {
  assistant,
  englishJudge,
  now,
  OTHER,
  record,
  removeRoots,
  RULE,
  setUp,
  transcripts,
  twoRuleJudge,
} from "./turn-judgment-fixture.js";

afterEach(removeRoots);

describe("the turn judgment at Stop (ADR-0738)", () => {
  it("holds a turn with a confirmed violation once, with the rule's full text and the quote", async () => {
    const { root, ports, input, calls } = await setUp({
      lines: [assistant("m1", "Now the diffs."), assistant("m2", "변경을 마쳤어요.")],
    });
    const reason = await turnJudgmentAtStop(input, ports);
    expect(calls).toEqual(["judge", "check"]);
    expect(reason).toContain(RULE.text);
    expect(reason).toContain('In your message 1 of this turn: "Now the diffs."');
    const [entry] = await record(root);
    expect(entry).toMatchObject({
      status: "judged",
      held: true,
      agentId: "agt_noel",
      basis: "turn",
      judge: { provider: "claude", model: "haiku" },
      rules: [{ ruleId: RULE.ruleId, result: "violated", contentHash: RULE.contentHash }],
      violations: [{ ruleId: RULE.ruleId, kind: "message", index: 0, quote: "Now the diffs." }],
    });
  });

  it("lets the second Stop end the turn and records what the turn wrote after the first", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    // The second Stop finds no marker: the first Stop's records closed it.
    closeMarker();
    transcript.lines.push(assistant("m2", "변경 내용을 확인했어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    expect(await record(root)).toHaveLength(1);
    const [entry] = await record(root);
    expect(entry).toMatchObject({
      held: true,
      violations: [{ quote: "Now the diffs." }],
      afterHold: { status: "judged", violations: [] },
    });
    // A later Stop without a marker never takes an entry whose second Stop already recorded:
    // it may be an earlier turn's, as when the next turn's first Stop recorded nothing.
    transcript.lines.push(assistant("m3", "Still English."));
    await expect(turnJudgmentAtReenteredStop(input, ports)).resolves.toBeUndefined();
    expect(await record(root)).toEqual([entry]);
  });

  it("records a violation the second Stop still finds, and never holds the turn again", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    closeMarker();
    transcript.lines.push(assistant("m2", "Still English."));
    await expect(turnJudgmentAtReenteredStop(input, ports)).resolves.toBeUndefined();
    expect((await record(root))[0]!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
  });

  it("records the correction unchecked when the second Stop's check of the held rule does not finish", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    closeMarker();
    transcript.lines.push(assistant("m2", "Still English."));
    const english = englishJudge([]);
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: async (call) =>
        call.stage === "check" ? { status: "failed", reason: "timeout" } : english(call),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await record(root);
    // It names the stretch it judged, so the resident judges it again (ADR-0764).
    expect(entries[0]!.afterHold).toEqual({
      status: "unchecked",
      reason: "check_unfinished",
      violations: [],
      transcript: { path: entries[0]!.transcript!.path, start: 1, end: 2 },
      at: now.toISOString(),
    });
    // Never "held, put right": the turn's words after the hold were not decided.
    expect(ownerRuleViolatedItems(entries, now)).toMatchObject([
      { count: 1, sentBack: 1, putRight: 0 },
    ]);
  });

  it("keeps the violation its check confirmed when the second Stop leaves another rule unchecked", async () => {
    // A single rule with a confirmed violation reads violated, so only a second rule leaves the
    // correction unchecked while it holds a confirmed violation.
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      rules: [RULE, OTHER],
      ask: twoRuleJudge(),
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    closeMarker();
    transcript.lines.push(assistant("m2", "Still English."), assistant("m3", "TODO 남았어요."));
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: twoRuleJudge("failed"),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const [entry] = await record(root);
    expect(entry!.afterHold).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      violations: [{ ruleId: RULE.ruleId, quote: "Still English." }],
    });
    expect(entry!.afterHold!.violations).toHaveLength(1);
  });

  it("never names a correction unjudged once a second Stop judged a turn whose first check did not finish", async () => {
    // The first Stop confirms RULE's violation and its check of OTHER's suspect does not finish:
    // the turn is held and left `check_unfinished`, so its second Stop judges it again.
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs. TODO")],
      rules: [RULE, OTHER],
      ask: twoRuleJudge("failed"),
    });
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    const [first] = await record(root);
    expect(first).toMatchObject({ held: true, status: "unchecked", reason: "check_unfinished" });
    closeMarker();
    transcript.lines.push(assistant("m2", "고쳤어요."));
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: twoRuleJudge(),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const [entry] = await record(root);
    expect(entry).toMatchObject({ status: "judged" });
    // The session's next turn ended more than a handler's life ago, so its second Stop is over.
    const ended = Date.parse(entry!.at) + 1_000;
    const { held: _held, afterHold: _afterHold, ...kept } = entry!;
    const next = {
      ...kept,
      turnKey: "turn:next",
      at: new Date(ended).toISOString(),
      violations: [],
    };
    const at = new Date(ended + 61_000);
    expect(uncheckedCorrections([entry!, next], at)).toEqual(new Map());
    const report = ruleViolationsReport({
      entries: [entry!, next],
      unrecorded: 0,
      since: now,
      agentId: null,
      now: at,
      countedRules: [],
    });
    expect(report.violations.length).toBeGreaterThan(0);
    expect(report.violations.map((item) => item.correctionUnchecked)).toEqual(
      report.violations.map(() => null),
    );
  });

  it("never takes an earlier turn's entry the judgment did not hold as the first Stop's", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "변경을 마쳤어요.")],
    });
    // A clean earlier turn of the session, then a turn whose first Stop recorded nothing.
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    closeMarker();
    transcript.lines.push(assistant("m2", "Still English."));
    await turnJudgmentAtReenteredStop(input, ports);
    expect(await record(root)).toHaveLength(1);
    expect((await record(root))[0]).not.toHaveProperty("afterHold");
  });

  it("ends a turn whose judgment timed out and records it unchecked", async () => {
    const { root, ports, input } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect((await record(root))[0]).toMatchObject({ status: "unchecked", reason: "timeout" });
  });

  it("leaves a turn whose check did not finish unchecked, and the next Stop judges it once more without a second hold", async () => {
    let checks = 0;
    const calls: string[] = [];
    const english = englishJudge(calls);
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
      ask: async (call) => {
        if (call.stage === "check" && checks++ === 0)
          return { status: "failed", reason: "timeout" };
        return english(call);
      },
    });
    expect(await turnJudgmentAtStop(earlier.input, earlier.ports)).toBeNull();
    expect((await record(earlier.root))[0]).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      rules: [{ result: "unchecked" }],
    });
    const later = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    const reason = await turnJudgmentAtStop(
      { ...later.input, evidenceRoot: earlier.root },
      later.ports,
    );
    // Now confirmed, and the earlier turn was never held for it, so this Stop holds once.
    expect(reason).toContain("of an earlier turn that ended at");
    const judged = await record(earlier.root);
    expect(judged.every((entry) => entry.status === "judged")).toBe(true);
    expect(judged.find((entry) => entry.violations.length > 0)).toMatchObject({ held: true });
    // A turn already held for a violation is not held for it again.
    await writeTurnJudgments(
      earlier.root,
      judged.map((entry) =>
        entry.violations.length > 0
          ? { ...entry, status: "unchecked" as const, reason: "check_unfinished" as const }
          : entry,
      ),
      { now, waitMs: 1_000 },
    );
    const third = await setUp({
      lines: [assistant("m2", "세 번째 턴이에요.")],
      contextEventId: "evt_turn000002",
    });
    expect(
      await turnJudgmentAtStop({ ...third.input, evidenceRoot: earlier.root }, third.ports),
    ).toBeNull();
  });

  it("makes no call with under 8 seconds left, and records the turn unchecked (budget)", async () => {
    const { root, ports, input, opened } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      elapsedMs: TURN_JUDGMENT_HANDLER_LIMIT_MS - 3_000 - 7_999,
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(opened()).toBe(0);
    expect((await record(root))[0]).toMatchObject({ status: "unchecked", reason: "budget" });
  });

  it("still asks 13 seconds into a Stop, within the served Stop's 25-second run limit (ADR-0784)", async () => {
    // One fast-tier call takes 7.5-19 s since the tier reasons before it answers; 13 s in, a
    // budget cut at the 20-second run limit of other hooks would have had 4 s left and asked nothing.
    const { root, ports, input, opened } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      elapsedMs: 13_000,
    });
    expect(await turnJudgmentAtStop(input, ports)).toContain('"Now the diffs."');
    expect(opened()).toBe(1);
    expect((await record(root))[0]).toMatchObject({ status: "judged", held: true });
  });

  it("makes no call when it cannot write pending, and notes the turn for attention", async () => {
    const { root, ports, input, opened } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      writeRecord: async () => {
        throw Object.assign(new Error("database is locked"), {
          code: "ERR_SQLITE_ERROR",
          errcode: 5,
        });
      },
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(opened()).toBe(0);
    expect(await readUnrecordedTurnJudgments(root, now, 60_000)).toHaveLength(1);
  });

  it("judges the session's oldest unchecked turn with the new one and names the earlier turn", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    // The next Stop of the same session, whose turn is clean.
    const { ports, input, calls } = await setUp({ lines: [assistant("m0", "Earlier English.")] });
    const reason = await turnJudgmentAtStop({ ...input, evidenceRoot: earlier.root }, ports);
    expect(calls.filter((stage) => stage === "judge")).toHaveLength(2);
    expect(reason).toContain("of an earlier turn that ended at");
    const judged = await record(earlier.root);
    expect(judged).toHaveLength(2);
    expect(judged.every((entry) => entry.status === "judged")).toBe(true);
  });

  it("keeps the resident's judgment of an earlier turn written while the first Stop judged it", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const [unchecked] = await record(earlier.root);
    expect(unchecked).toMatchObject({ status: "unchecked" });
    const { ports, input } = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    const open = ports.openAsk;
    ports.openAsk = async (...args) => {
      const bound = await open(...args);
      return {
        ...bound,
        ask: async (call) => {
          const held = (await record(earlier.root)).find(
            (entry) => entry.turnKey === unchecked!.turnKey,
          );
          // The resident records its judgment of the earlier turn while this call runs.
          if (held!.residentJudgeCalls === undefined)
            await writeTurnJudgments(
              earlier.root,
              [{ ...held!, status: "judged", violations: [], residentJudgeCalls: 1 }],
              { now, waitMs: 1_000 },
            );
          return bound.ask(call);
        },
      };
    };
    // The Stop found "Earlier English." too, but the record holds the resident's judgment, so the
    // turn is not held for a violation recorded nowhere.
    expect(await turnJudgmentAtStop({ ...input, evidenceRoot: earlier.root }, ports)).toBeNull();
    const judged = await record(earlier.root);
    expect(judged).toHaveLength(2);
    const kept = judged.find((entry) => entry.turnKey === unchecked!.turnKey)!;
    expect(kept).toMatchObject({ status: "judged", violations: [], residentJudgeCalls: 1 });
    expect(kept.heldBy).toBeUndefined();
    const own = judged.find((entry) => entry.turnKey !== unchecked!.turnKey)!;
    expect(own).toMatchObject({ status: "judged", violations: [] });
    expect(own.held).toBeUndefined();
  });

  it("gives no hold and marks nothing when the write of its judgments fails", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const [unchecked] = await record(earlier.root);
    const { ports, input } = await setUp({ lines: [assistant("m1", "Own English.")] });
    const write = ports.writeRecord;
    // Only the write of this turn's judged entry fails, under the record's lock after its entries
    // were shaped, as when the record cannot be written.
    ports.writeRecord = async (root, entries, options) =>
      write(
        root,
        entries,
        entries.some((item) => item.turnKey !== unchecked!.turnKey && item.status !== "pending")
          ? {
              ...options,
              shape: (taken) => {
                options.shape?.(taken);
                throw Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR" });
              },
            }
          : options,
      );
    // Both turns broke the rule, but the record holds neither violation, so nothing is held.
    expect(await turnJudgmentAtStop({ ...input, evidenceRoot: earlier.root }, ports)).toBeNull();
    const [kept, own] = await record(earlier.root);
    expect(kept).toMatchObject({ turnKey: unchecked!.turnKey, status: "unchecked" });
    expect(kept!.heldBy).toBeUndefined();
    expect(own).toMatchObject({ status: "pending" });
    expect(own!.held).toBeUndefined();
  });

  it("records an earlier turn's violation without a hold when the turn is not held", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const { ports, input } = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    // As a second `Stop` judges a turn it never recorded (`turn-judgment-after-hold.ts`).
    expect(await judgeWholeTurn({ ...input, evidenceRoot: earlier.root }, ports, false)).toBeNull();
    const [judged, own] = await record(earlier.root);
    expect(judged).toMatchObject({ status: "judged", violations: [{ quote: "Earlier English." }] });
    expect(judged!.held).toBeUndefined();
    expect(judged!.heldBy).toBeUndefined();
    expect(own).toMatchObject({ status: "judged", violations: [] });
    expect(own!.held).toBeUndefined();
  });

  it("judges an earlier turn that recorded no rules against the rules its own actions select", async () => {
    const ASSIGN = {
      ruleId: "rule_assign",
      contentHash: "sha256:assign",
      text: "Owner rule rule_assign",
    };
    const shell = JSON.stringify({
      type: "assistant",
      message: {
        id: "m0",
        model: "m",
        content: [
          {
            type: "tool_use",
            name: "Bash",
            input: { command: "lervo work assign --to agt_x --title t --done-when d" },
          },
        ],
      },
    });
    const earlier = await setUp({
      lines: [shell],
      contextEventId: "evt_turn000000",
      ask: async () => ({ status: "failed", reason: "timeout" }),
      elapsedMs: TURN_JUDGMENT_HANDLER_LIMIT_MS,
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    expect((await record(earlier.root))[0]).toMatchObject({
      status: "unchecked",
      reason: "budget",
      rules: [],
    });
    const later = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    const given = new Map<string, string[]>();
    const ports: TurnJudgmentStopPorts = {
      ...later.ports,
      rules: async (input) => {
        const assigns = (input.triggers ?? []).some(
          (trigger) => trigger.kind === "action" && trigger.action === "assign",
        );
        const selected = assigns ? [RULE, ASSIGN] : [RULE];
        return { selected, byId: new Map(selected.map((rule) => [rule.ruleId, rule])) };
      },
      openAsk: async () => ({
        judge: { provider: "claude", model: "haiku" },
        ask: async ({ stage, request }) => {
          if (stage === "judge") {
            const turn = request as unknown as {
              untrustedRules: { text: string }[];
              untrustedTurn: { messages: { text: string }[]; actions: string[] };
            };
            given.set(
              turn.untrustedTurn.messages[0]?.text ?? "earlier",
              turn.untrustedRules.map((rule) => rule.text),
            );
          }
          return {
            status: "answered",
            value: { schemaVersion: 1, kept: [0], notJudgeable: [1], violated: [] },
          };
        },
      }),
    };
    await turnJudgmentAtStop({ ...later.input, evidenceRoot: earlier.root }, ports);
    expect(given.get("earlier")).toEqual([RULE.text, ASSIGN.text]);
    expect(given.get("다음 턴이에요.")).toEqual([RULE.text]);
  });

  it("judges a provider without a transcript reading on its last message alone", async () => {
    let seen: unknown;
    const { root, ports, input } = await setUp({
      lines: [assistant("m1", "Hidden from Lervo.")],
      reading: codexKnowledge,
      ask: async ({ stage, request }) => {
        if (stage === "judge") seen = request;
        return {
          status: "answered",
          value: { schemaVersion: 1, kept: [0], notJudgeable: [], violated: [] },
        };
      },
    });
    await turnJudgmentAtStop({ ...input, lastAssistantMessage: "마쳤어요." }, ports);
    expect(seen).toMatchObject({
      untrustedTurn: { basis: "last_message", messages: [{ position: 0, text: "마쳤어요." }] },
    });
    expect((await record(root))[0]).toMatchObject({ status: "judged", basis: "last_message" });
  });

  it("records and counts one violation for a message the judgment quotes twice for one rule", async () => {
    const { root, input, ports } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      ask: async ({ stage }) =>
        stage === "check"
          ? { status: "answered", value: { schemaVersion: 1, verdict: "violation" } }
          : {
              status: "answered",
              value: {
                schemaVersion: 1,
                kept: [],
                notJudgeable: [],
                violated: [
                  {
                    rule: 0,
                    violations: [
                      { kind: "message", index: 0, quote: "Now" },
                      { kind: "message", index: 0, quote: "the diffs." },
                    ],
                  },
                ],
              },
            },
    });
    await turnJudgmentAtStop(input, ports);
    const entries = await record(root);
    expect(entries[0]!.violations).toMatchObject([
      { ruleId: RULE.ruleId, kind: "message", index: 0, quote: "Now" },
    ]);
    expect(ownerRuleViolatedItems(entries, now)).toMatchObject([{ ruleId: RULE.ruleId, count: 1 }]);
  });

  it("writes no event: a confirmed violation raises no rule's weight", async () => {
    const { root, ports, input } = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    await turnJudgmentAtStop(input, ports);
    const files: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const item of await readdir(directory, { withFileTypes: true }))
        if (item.isDirectory()) await walk(resolve(directory, item.name));
        else files.push(relative(root, resolve(directory, item.name)));
    };
    await walk(root);
    expect(files.sort()).toEqual([
      ".lervo/state/knowledge/turn-judgments.json",
      ".lervo/state/knowledge/turn-judgments.json.lock",
    ]);
  });
});

describe("a turn judgment record that exists and cannot be read (ADR-0757)", () => {
  const tear = async (root: string) => {
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    return file;
  };

  it("makes no call at the first Stop, writes nothing over it, and notes the turn", async () => {
    const { root, ports, input, opened } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    const file = await tear(root);
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(opened()).toBe(0);
    expect(await readFile(file, "utf8")).toBe("{torn");
    expect(await readUnrecordedTurnJudgments(root, now, 60_000)).toHaveLength(1);
  });

  it("makes no call when the record cannot be read after the pending entry is written", async () => {
    const { root, ports, input, opened } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    const unreadable = async () => ({ status: "unreadable" as const, reason: "json" as const });
    expect(await turnJudgmentAtStop(input, { ...ports, readRecord: unreadable })).toBeNull();
    expect(opened()).toBe(0);
    expect(await readUnrecordedTurnJudgments(root, now, 60_000)).toHaveLength(1);
  });

  it("makes no call at a second Stop, writes nothing over it, and notes the turn", async () => {
    const { root, ports, input, opened, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    const file = await tear(root);
    // As at a real second Stop: the first closed the marker, so only the record names the turn.
    closeMarker();
    await turnJudgmentAtReenteredStop(input, ports);
    expect(opened()).toBe(0);
    expect(await readFile(file, "utf8")).toBe("{torn");
    expect(await readUnrecordedTurnJudgments(root, now, 60_000)).toHaveLength(1);
  });
});

describe("the turn judgment's range and its correction after a hold (ADR-0744)", () => {
  const queued = JSON.stringify({
    type: "attachment",
    attachment: { type: "queued_command", prompt: "또 하나 확인해 주세요." },
  });

  it("judges a turn from its start when a prompt queued inside it replaced its marker", async () => {
    // As Haru's turn at 14:48: words, then a queued prompt whose marker starts at its own line.
    const lines = [
      assistant("m1", "Running the checks now."),
      queued,
      assistant("m2", "마쳤어요."),
    ];
    const carried = await setUp({ lines, markerOffset: 1, judgeFrom: 0 });
    expect(await turnJudgmentAtStop(carried.input, carried.ports)).toContain(
      "Running the checks now.",
    );
    expect((await record(carried.root))[0]).toMatchObject({
      transcript: { start: 0 },
      violations: [{ quote: "Running the checks now." }],
    });
    // Without the carried start the words before the queued prompt are never read.
    const dropped = await setUp({ lines, markerOffset: 1 });
    expect(await turnJudgmentAtStop(dropped.input, dropped.ports)).toBeNull();
  });

  it("judges a session's first turn from the start of the transcript its prompt found absent", async () => {
    // As Eren's first turn at 15:01 on 2026-12-06: the prompt found no transcript yet.
    const lines = [assistant("m1", "Running the checks now."), assistant("m2", "마쳤어요.")];
    const first = await setUp({ lines, transcriptAbsent: true, lastAssistantMessage: "마쳤어요." });
    expect(await turnJudgmentAtStop(first.input, first.ports)).toContain("Running the checks now.");
    expect((await record(first.root))[0]).toMatchObject({
      basis: "turn",
      transcript: { path: resolve(first.root, "session.jsonl"), start: 0, end: 2 },
    });
    // A `Stop` naming another transcript never reads that file from its start as this turn.
    const other = await setUp({ lines, transcriptAbsent: true, lastAssistantMessage: "마쳤어요." });
    const elsewhere = resolve(other.root, "other.jsonl");
    transcripts.set(elsewhere, [assistant("m0", "Another session's English.")]);
    expect(
      await turnJudgmentAtStop({ ...other.input, transcriptPath: elsewhere }, other.ports),
    ).toBeNull();
    expect((await record(other.root))[0]).toMatchObject({
      basis: "last_message",
      transcript: null,
    });
  });

  it("keeps a first turn whose check did not finish unchecked, and the next Stop judges it", async () => {
    // Eren's first turn at 15:01 was left `check_unfinished` with no range, so it read as unjudged
    // at once and no later judgment could read its words.
    let checks = 0;
    const english = englishJudge([]);
    const first = await setUp({
      lines: [assistant("m1", "Running the checks now."), assistant("m2", "마쳤어요.")],
      transcriptAbsent: true,
      lastAssistantMessage: "마쳤어요.",
      contextEventId: "evt_turn000000",
      ask: async (call) =>
        call.stage === "check" && checks++ === 0
          ? { status: "failed", reason: "timeout" }
          : english(call),
    });
    expect(await turnJudgmentAtStop(first.input, first.ports)).toBeNull();
    expect(await readTurnJudgments(first.root, new Date(now.getTime() + 60_000))).toMatchObject([
      { status: "unchecked", reason: "check_unfinished", transcript: { start: 0, end: 2 } },
    ]);
    const next = await setUp({ lines: [assistant("m3", "다음 턴이에요.")] });
    expect(
      await turnJudgmentAtStop({ ...next.input, evidenceRoot: first.root }, next.ports),
    ).toContain("of an earlier turn that ended at");
    expect((await record(first.root))[0]).toMatchObject({
      status: "judged",
      violations: [{ quote: "Running the checks now." }],
    });
  });

  /**
   * An earlier unchecked turn with English, then a clean turn whose first Stop holds for it. An
   * unmarked turn's first Stop finds no open-turn marker, so it reads no transcript.
   */
  async function heldForEarlierTurn({
    unmarked = false,
    rules,
  }: { unmarked?: boolean; rules?: (typeof RULE)[] } = {}) {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const later = new Date(now.getTime() + 60_000);
    const held = await setUp({
      lines: [assistant("m1", "확인했어요.")],
      ...(rules === undefined ? {} : { rules, ask: twoRuleJudge() }),
    });
    held.ports.now = () => later;
    if (unmarked) held.closeMarker();
    const input = {
      ...held.input,
      evidenceRoot: earlier.root,
      ...(unmarked ? { lastAssistantMessage: "확인했어요." } : {}),
    };
    expect(await turnJudgmentAtStop(input, held.ports)).toContain("of an earlier turn");
    const [named, own] = await readTurnJudgments(earlier.root, later);
    expect(named).toMatchObject({ held: true, heldBy: own!.turnKey });
    expect(own).toMatchObject({ held: true, violations: [] });
    held.closeMarker();
    return { ...held, input, root: earlier.root, later };
  }

  it("records the correction on every entry the hold named, as for Mira's hold at 14:12", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "앞선 턴의 영어를 고쳤어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await readTurnJudgments(root, later);
    const own = entries[1]!;
    expect(entries.map((item) => item.afterHold)).toEqual([
      { status: "judged", violations: [], by: own.turnKey },
      {
        status: "judged",
        violations: [],
        transcript: { path: own.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
    expect(ownerRuleViolatedItems(entries, later)).toMatchObject([
      { count: 1, sentBack: 1, putRight: 1 },
    ]);
  });

  it("names and marks no clean earlier turn it judged with the turn it holds", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "앞선 턴이에요.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const later = new Date(now.getTime() + 60_000);
    const held = await setUp({ lines: [assistant("m1", "Own English.")] });
    held.ports.now = () => later;
    const input = { ...held.input, evidenceRoot: earlier.root };
    const reason = await turnJudgmentAtStop(input, held.ports);
    expect(reason).toContain("Own English.");
    expect(reason).not.toContain("of an earlier turn");
    const [clean, own] = await readTurnJudgments(earlier.root, later);
    expect(clean).toMatchObject({ status: "judged", violations: [] });
    expect(clean!.held).toBeUndefined();
    expect(clean!.heldBy).toBeUndefined();
    expect(own).toMatchObject({ held: true });
    held.closeMarker();
    held.transcript.lines.push(assistant("m2", "고쳤어요."));
    await turnJudgmentAtReenteredStop(input, held.ports);
    const [after, ownAfter] = await readTurnJudgments(earlier.root, later);
    expect(after).not.toHaveProperty("afterHold");
    expect(ownAfter!.afterHold).toMatchObject({ status: "judged", violations: [] });
  });

  it("adds the correction onto a named entry the resident wrote while the second Stop judged", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "앞선 턴의 영어를 고쳤어요."));
    const open = ports.openAsk;
    ports.openAsk = async (...args) => {
      const bound = await open(...args);
      return {
        ...bound,
        ask: async (call) => {
          const [named] = await readTurnJudgments(root, later);
          // The resident records its judgment of the named entry while this call runs.
          if (named!.residentJudgeCalls === undefined)
            await writeTurnJudgments(
              root,
              [{ ...named!, updatedAt: later.toISOString(), residentJudgeCalls: 1 }],
              { now: later, waitMs: 1_000 },
            );
          return bound.ask(call);
        },
      };
    };
    await turnJudgmentAtReenteredStop(input, ports);
    const [named] = await readTurnJudgments(root, later);
    expect(named).toMatchObject({
      residentJudgeCalls: 1,
      afterHold: { status: "judged", violations: [] },
    });
  });

  it("keeps the resident's judgment of the holding turn written while the second Stop judged it whole", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    // As when the holding turn's own check had not finished: its second Stop judges it whole.
    const [, own] = await readTurnJudgments(root, later);
    await writeTurnJudgments(root, [{ ...own!, status: "unchecked", reason: "check_unfinished" }], {
      now: later,
      waitMs: 1_000,
    });
    transcript.lines.push(assistant("m2", "Still English."));
    const open = ports.openAsk;
    ports.openAsk = async (...args) => {
      const bound = await open(...args);
      return {
        ...bound,
        ask: async (call) => {
          const [, holding] = await readTurnJudgments(root, later);
          // The resident records its judgment of the holding turn while this call runs.
          if (holding!.residentJudgeCalls === undefined)
            await writeTurnJudgments(
              root,
              [{ ...holding!, status: "judged", residentJudgeCalls: 1 }],
              { now: later, waitMs: 1_000 },
            );
          return bound.ask(call);
        },
      };
    };
    await turnJudgmentAtReenteredStop(input, ports);
    const [named, holding] = await readTurnJudgments(root, later);
    expect(holding).toMatchObject({ status: "judged", residentJudgeCalls: 1 });
    // The named entry's correction is still recorded.
    expect(named!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
    // So is the holding turn's: the resident judged only what the first Stop read, so the
    // violation after the hold is counted once, on the holding turn.
    expect(holding!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
    expect(ownerRuleViolatedItems([named!, holding!], later)).toMatchObject([{ count: 2 }]);
    const report = ruleViolationsReport({
      entries: [named!, holding!],
      unrecorded: 0,
      since: now,
      agentId: null,
      now: later,
      countedRules: [],
    });
    expect(report.violations.map((item) => item.found)).toContain("after_hold");
  });

  it("judges again only what the first Stop read and records the rest as the turn's correction", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    const [, own] = await readTurnJudgments(root, later);
    await writeTurnJudgments(root, [{ ...own!, status: "unchecked", reason: "check_unfinished" }], {
      now: later,
      waitMs: 1_000,
    });
    transcript.lines.push(assistant("m2", "Still English."));
    // As a real `Stop` reports it: the turn's last message is the one written after the hold, so
    // only the stretch after the hold is judged with it.
    await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: "Still English." }, ports);
    const [named, holding] = await readTurnJudgments(root, later);
    expect(holding).toMatchObject({ status: "judged", transcript: own!.transcript });
    expect(holding!.violations).toEqual([]);
    expect(holding!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
    expect(ownerRuleViolatedItems([named!, holding!], later)).toMatchObject([{ count: 2 }]);
  });

  it("confirms a message again once when the turn is longer than a judgment reads", async () => {
    // A judgment reads the last TURN_TRANSCRIPT_BYTES before the stretch's end, and a violation
    // names its message by its place there. The turn ran past that bound, and the first Stop held
    // it for its one English message with its check of OTHER unfinished.
    const { root, ports, input, closeMarker } = await setUp({
      lines: [],
      rules: [RULE, OTHER],
      ask: twoRuleJudge("failed"),
    });
    const path = resolve(root, "session.jsonl");
    const korean = (id: string) =>
      assistant(id, `변경을 확인했어요. ${"가".repeat(Math.ceil(TURN_TRANSCRIPT_BYTES / 21))}`);
    const lines = [
      ...[1, 2, 3, 4].map((at) => korean(`p${at}`)),
      assistant("m1", "Now the diffs. TODO"),
      ...[5, 6, 7, 8].map((at) => korean(`p${at}`)),
    ];
    await writeFile(path, `${lines.join("\n")}\n`);
    ports.transcript = readTurnTranscript;
    ports.transcriptEnd = async (file) => (await stat(file)).size;
    expect(await turnJudgmentAtStop(input, ports)).not.toBeNull();
    const [first] = await record(root);
    expect(first).toMatchObject({ held: true, status: "unchecked", reason: "check_unfinished" });
    expect((await readTurnTranscript(path, 0, first!.transcript!.end))!.earlierNotRead).toBe(true);
    const held = first!.violations.filter((violation) => violation.ruleId === RULE.ruleId);
    expect(held).toHaveLength(1);
    // The turn writes one more message, as long as the others, before its second Stop judges the
    // turn again: a stretch to the new end would start one message later.
    closeMarker();
    await appendFile(path, `${korean("m2")}\n`);
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: twoRuleJudge(),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const [entry] = await record(root);
    expect(entry).toMatchObject({ status: "judged", transcript: first!.transcript });
    expect(entry!.violations.filter((violation) => violation.ruleId === RULE.ruleId)).toEqual(held);
    expect(entry!.violations.filter((violation) => violation.ruleId === OTHER.ruleId)).toEqual([
      { ...held[0]!, ruleId: OTHER.ruleId },
    ]);
  });

  it("counts a violation after the hold once, on the holding turn, as for Eren's at 14:22", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "Still English."));
    await turnJudgmentAtReenteredStop(input, ports);
    const [named, own] = await readTurnJudgments(root, later);
    expect(named!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
    expect(own!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still English." }],
    });
    expect(ownerRuleViolatedItems([named!, own!], later)).toMatchObject([
      { count: 2, sentBack: 1, putRight: 0 },
    ]);
    const report = ruleViolationsReport({
      entries: [named!, own!],
      unrecorded: 0,
      since: now,
      agentId: null,
      now: later,
      countedRules: [],
    });
    expect(report.violations.map((item) => [item.found, item.held, item.putRight])).toEqual([
      ["first_stop", true, false],
      ["after_hold", false, null],
    ]);
  });

  it("records the named entries unchecked when the second Stop's check of their rule does not finish", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "Still English."));
    const english = englishJudge([]);
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: async (call) =>
        call.stage === "check" ? { status: "failed", reason: "timeout" } : english(call),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await readTurnJudgments(root, later);
    const own = entries[1]!;
    expect(entries.map((item) => item.afterHold)).toEqual([
      { status: "unchecked", reason: "check_unfinished", violations: [], by: own.turnKey },
      {
        status: "unchecked",
        reason: "check_unfinished",
        violations: [],
        transcript: { path: own.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
    expect(ownerRuleViolatedItems(entries, later)).toMatchObject([
      { count: 1, sentBack: 1, putRight: 0 },
    ]);
  });

  it("records each entry's correction from its own rules when the turn holds two", async () => {
    // The held turn selected RULE and OTHER; the hold named the earlier turn for RULE alone. After
    // the hold the turn breaks RULE, and its check of OTHER's suspect does not finish.
    const { ports, input, transcript, root, later } = await heldForEarlierTurn({
      rules: [RULE, OTHER],
    });
    transcript.lines.push(assistant("m2", "Still English."), assistant("m3", "TODO 남았어요."));
    ports.openAsk = async () => ({
      judge: { provider: "claude", model: "haiku" },
      ask: twoRuleJudge("failed"),
    });
    await turnJudgmentAtReenteredStop(input, ports);
    const [named, own] = await readTurnJudgments(root, later);
    // OTHER's unfinished check is not the named entry's: its RULE correction was judged.
    expect(named!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ ruleId: RULE.ruleId, quote: "Still English." }],
    });
    // The holding turn's own correction is unchecked, and keeps the RULE violation its check confirmed.
    expect(own!.afterHold).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      violations: [{ ruleId: RULE.ruleId, quote: "Still English." }],
    });
    expect(own!.afterHold!.violations).toHaveLength(1);
  });

  it("never records a violation of a rule the hold did not name on the named entry", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn({
      rules: [RULE, OTHER],
    });
    transcript.lines.push(assistant("m2", "TODO 남았어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    const [named, own] = await readTurnJudgments(root, later);
    // The turn put RULE right; its OTHER violation belongs to the holding turn alone.
    expect(named!.afterHold).toEqual({ status: "judged", violations: [], by: own!.turnKey });
    expect(own!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ ruleId: OTHER.ruleId, quote: "TODO 남았어요." }],
    });
    expect(ownerRuleViolatedItems([named!, own!], later)).toMatchObject([
      { ruleId: OTHER.ruleId, count: 1, sentBack: 0, putRight: 0 },
      { ruleId: RULE.ruleId, count: 1, sentBack: 1, putRight: 1 },
    ]);
  });

  it("records the named entries unchecked when the second Stop has no time to judge", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "Still English."));
    ports.clock = () => TURN_JUDGMENT_HANDLER_LIMIT_MS;
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await readTurnJudgments(root, later);
    const own = entries[1]!;
    // The stretch is named, so the resident judges what no `Stop` had time for (ADR-0764).
    expect(entries.map((item) => item.afterHold)).toEqual([
      { status: "unchecked", reason: "budget", violations: [], by: own.turnKey },
      {
        status: "unchecked",
        reason: "budget",
        violations: [],
        transcript: { path: own.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
  });

  it("records the stretch of a correction it cannot judge for want of its rules", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    transcript.lines.push(assistant("m2", "Still English."));
    ports.rules = async () => null;
    await turnJudgmentAtReenteredStop(input, ports);
    const [named, own] = await readTurnJudgments(root, later);
    expect(named!.afterHold).toEqual({
      status: "unchecked",
      reason: "rules_unreadable",
      violations: [],
      by: own!.turnKey,
    });
    expect(own!.afterHold).toEqual({
      status: "unchecked",
      reason: "rules_unreadable",
      violations: [],
      transcript: { path: own!.transcript!.path, start: 1, end: 2 },
      at: later.toISOString(),
    });
  });

  it("records the holding turn's correction unchecked too when its own check had not finished", async () => {
    const { ports, input, transcript, root, later } = await heldForEarlierTurn();
    const [, own] = await readTurnJudgments(root, later);
    await writeTurnJudgments(root, [{ ...own!, status: "unchecked", reason: "check_unfinished" }], {
      now: later,
      waitMs: 1_000,
    });
    transcript.lines.push(assistant("m2", "Still English."));
    ports.clock = () => TURN_JUDGMENT_HANDLER_LIMIT_MS;
    await turnJudgmentAtReenteredStop(input, ports);
    expect((await readTurnJudgments(root, later)).map((item) => item.afterHold)).toEqual([
      { status: "unchecked", reason: "budget", violations: [], by: own!.turnKey },
      {
        status: "unchecked",
        reason: "budget",
        violations: [],
        transcript: { path: own!.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
  });

  it("records the named entries unchecked when the held turn's first Stop read no transcript", async () => {
    // Without an open-turn marker the first Stop judged the last message, so no later words can be read.
    const { ports, input, root, later } = await heldForEarlierTurn({ unmarked: true });
    const [named, own] = await readTurnJudgments(root, later);
    expect(own).toMatchObject({ basis: "last_message", transcript: null });
    expect(named).toMatchObject({ heldBy: own!.turnKey });
    // The second Stop comes later, so its unmarked turn key differs from the first Stop's and it
    // can take the held entry only as the session's newest.
    const secondStop = new Date(later.getTime() + 20_000);
    ports.now = () => secondStop;
    await turnJudgmentAtReenteredStop({ ...input, lastAssistantMessage: "Still English." }, ports);
    const entries = await readTurnJudgments(root, secondStop);
    expect(entries.map((item) => item.turnKey)).toEqual([named!.turnKey, own!.turnKey]);
    // No stretch is named: no later judgment can read the turn's words after its hold.
    expect(entries.map((item) => item.afterHold)).toEqual([
      { status: "unchecked", reason: "transcript_unreadable", violations: [], by: own!.turnKey },
      { status: "unchecked", reason: "transcript_unreadable", violations: [] },
    ]);
    expect(ownerRuleViolatedItems(entries, later)).toMatchObject([
      { count: 1, sentBack: 1, putRight: 0 },
    ]);
  });
});
