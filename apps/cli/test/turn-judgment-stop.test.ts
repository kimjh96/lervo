import { appendFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { codexKnowledge } from "@lervo/adapter-codex/knowledge";
import {
  readTurnJudgments,
  readTurnTranscript,
  readUnrecordedTurnJudgments,
  TURN_JUDGMENT_RECORD_PATH,
  uncheckedCorrections,
  writeTurnJudgments,
  type OwnerRuleTurnAsk,
} from "@lervo/repository-knowledge-runtime";

import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { judgeWholeTurn, turnJudgmentAtStop } from "../src/turn-judgment-stop.js";
import { TURN_JUDGMENT_HANDLER_LIMIT_MS } from "../src/turn-judgment-time.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";
import { ruleViolationsReport } from "../src/rule-violations-report.js";

import {
  assistant,
  englishJudge,
  now,
  OTHER,
  record,
  recordJudge,
  removeRoots,
  RULE,
  sendBackUnwritten,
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
      // Where the turn ran, so a notice quoting it can name it after the transcript is gone.
      session: { id: "session-1", conversationId: "wsp_1" },
      basis: "turn",
      judge: { provider: "claude", model: "haiku" },
      rules: [{ ruleId: RULE.ruleId, result: "violated", contentHash: RULE.contentHash }],
      violations: [{ ruleId: RULE.ruleId, kind: "message", index: 0, quote: "Now the diffs." }],
    });
  });

  it("holds a turn for a work record it wrote that breaks a rule, with the record's words (ADR-0877)", async () => {
    const read: unknown[] = [];
    const { root, ports, input } = await setUp({
      lines: [assistant("m1", "맡겼어요.")],
      ask: recordJudge,
      writtenRecords: async ({ root: from, agent, lines, starts }) => {
        read.push([from, agent, lines.length, starts]);
        return [{ title: "Rust 폴더", doneWhen: "Rust 결과물만 줄어요", at: 0 }];
      },
    });
    const linkedWorktree = { ...input, executionRoot: resolve(root, "worktree") };
    expect(await turnJudgmentAtStop(linkedWorktree, ports)).toContain(
      'In your written work record 1 of this turn: "Rust 결과물만 줄어요"',
    );
    // The repository's records, not those of the worktree the session works in.
    expect(read).toEqual([[root, { agentId: "agt_noel", conversationId: "wsp_1" }, 1, [0]]]);
    expect((await record(root))[0]).toMatchObject({
      violations: [{ kind: "record", index: 0, quote: "Rust 결과물만 줄어요" }],
    });
  });

  it("judges the repository's records written after the hold too, from a linked worktree (ADR-0877)", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    const linkedWorktree = { ...input, executionRoot: resolve(root, "worktree") };
    await turnJudgmentAtStop(linkedWorktree, ports);
    closeMarker();
    transcript.lines.push(assistant("m2", "변경 내용을 확인했어요."));
    const read: string[] = [];
    ports.writtenRecords = async ({ root: from }) => {
      read.push(from);
      return [];
    };
    await turnJudgmentAtReenteredStop(linkedWorktree, ports);
    expect(new Set(read)).toEqual(new Set([root]));
  });

  it("leaves a turn unchecked, without a call, when its written records cannot be read", async () => {
    const { root, ports, input, calls } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
      writtenRecords: async () => {
        throw new Error("store");
      },
    });
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(calls).toEqual([]);
    expect((await record(root))[0]).toMatchObject({
      status: "unchecked",
      reason: "work_unreadable",
    });
  });

  it("records the calls of each Stop under the turn they judged (ADR-0875)", async () => {
    const { root, ports, input, transcript, closeMarker } = await setUp({
      lines: [assistant("m1", "Now the diffs.")],
    });
    await turnJudgmentAtStop(input, ports);
    closeMarker();
    transcript.lines.push(assistant("m2", "변경 내용을 확인했어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    const [entry] = await record(root);
    const day = now.toISOString().slice(0, 10);
    const starts = (
      await readFile(resolve(root, `.lervo/state/knowledge/judgment-calls/${day}.jsonl`), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind: string; source: string })
      .filter((line) => line.kind === "start");
    expect(new Set(starts.map((line) => line.source))).toEqual(
      new Set(["turn_end", "turn_after_hold"]),
    );
    for (const line of starts)
      expect(line).toMatchObject({
        sessionDigest: entry!.sessionDigest,
        turnKey: entry!.turnKey,
        wordsEnd: null,
      });
  });

  it("records a session no Lervo agent runs with no conversation", async () => {
    const { root, ports, input } = await setUp({ lines: [assistant("m1", "Now the diffs.")] });
    await turnJudgmentAtStop(input, { ...ports, agent: async () => ({ status: "none" }) });
    const [entry] = await record(root);
    expect(entry).toMatchObject({
      agentId: null,
      session: { id: "session-1", conversationId: null },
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
    expect(ownerRuleViolatedItems(entries, now, [], { records: [], unreadable: 0 })).toMatchObject([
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
      standing: () => "in_force",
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

  it("leaves a turn whose check did not finish unchecked, and the next Stop judges only its own turn", async () => {
    let checks = 0;
    const english = englishJudge([]);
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
    const [unchecked] = await record(earlier.root);
    expect(unchecked).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      rules: [{ result: "unchecked" }],
    });
    // The resident judges the earlier turn (ADR-0796); this Stop asks about its own turn alone.
    const later = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    const seen: string[][] = [];
    const ask = later.ports.openAsk;
    later.ports.openAsk = async (...args) => {
      const bound = await ask(...args);
      return {
        ...bound,
        ask: async (call) => {
          if (call.stage === "judge") {
            const { untrustedTurn } = call.request as unknown as {
              untrustedTurn: { messages: { text: string }[] };
            };
            seen.push(untrustedTurn.messages.map((message) => message.text));
          }
          return bound.ask(call);
        },
      };
    };
    for (const hold of [true, false]) {
      seen.length = 0;
      expect(
        await judgeWholeTurn({ ...later.input, evidenceRoot: earlier.root }, later.ports, hold),
      ).toBeNull();
      expect(seen).toEqual([["다음 턴이에요."]]);
      const [kept, own] = await record(earlier.root);
      expect(kept).toEqual(unchecked);
      expect(own).toMatchObject({ status: "judged", violations: [] });
      expect(own!.held).toBeUndefined();
    }
  });

  it("holds once for an earlier turn the resident judged after its Stop, written while this Stop judged", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      ask: async () => ({ status: "failed", reason: "timeout" }),
      contextEventId: "evt_turn000000",
    });
    await turnJudgmentAtStop(earlier.input, earlier.ports);
    const [unchecked] = await record(earlier.root);
    const resident = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
    });
    // Its send-back could not be written, so a hold is what tells it (ADR-0854).
    resident.ports.sendBack = sendBackUnwritten;
    const second = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    const open = second.ports.openAsk;
    second.ports.openAsk = async (...args) => {
      const bound = await open(...args);
      return {
        ...bound,
        ask: async (call) => {
          // The resident records its judgment of the earlier turn while this call runs.
          if ((await record(earlier.root))[0]!.status === "unchecked")
            await judgeWholeTurn(
              { ...resident.input, evidenceRoot: earlier.root },
              resident.ports,
              false,
            );
          return bound.ask(call);
        },
      };
    };
    // Read after this Stop chose what to hold, so it keeps the resident's entry and holds nothing.
    expect(
      await turnJudgmentAtStop({ ...second.input, evidenceRoot: earlier.root }, second.ports),
    ).toBeNull();
    const [judged] = await record(earlier.root);
    expect(judged).toMatchObject({
      turnKey: unchecked!.turnKey,
      status: "judged",
      violations: [{ quote: "Earlier English." }],
    });
    expect(judged!.held).toBeUndefined();
    // The next Stop holds once for it (ADR-0753), and the one after it holds nothing.
    const third = await setUp({
      lines: [assistant("m2", "세 번째 턴이에요.")],
      contextEventId: "evt_turn000002",
    });
    expect(
      await turnJudgmentAtStop({ ...third.input, evidenceRoot: earlier.root }, third.ports),
    ).toContain("of an earlier turn that ended at");
    const fourth = await setUp({
      lines: [assistant("m3", "네 번째 턴이에요.")],
      contextEventId: "evt_turn000003",
    });
    expect(
      await turnJudgmentAtStop({ ...fourth.input, evidenceRoot: earlier.root }, fourth.ports),
    ).toBeNull();
    const entries = await record(earlier.root);
    const holder = entries.find((entry) => entry.held === true && entry.heldBy === undefined);
    expect(entries.find((entry) => entry.turnKey === unchecked!.turnKey)).toMatchObject({
      held: true,
      heldBy: holder!.turnKey,
    });
    expect(holder!.transcript).toMatchObject({ path: resolve(third.root, "session.jsonl") });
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

  it("gives no hold and marks nothing when the write of its judgments fails", async () => {
    // An earlier turn the resident judged after its Stop: a violation no hold has reached.
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
    });
    await judgeWholeTurn(earlier.input, earlier.ports, false);
    const [unchecked] = await record(earlier.root);
    expect(unchecked).toMatchObject({ status: "judged", violations: [{}] });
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
    // Both turns broke the rule, but the write that would mark them failed, so nothing is held.
    expect(await turnJudgmentAtStop({ ...input, evidenceRoot: earlier.root }, ports)).toBeNull();
    const [kept, own] = await record(earlier.root);
    expect(kept).toEqual(unchecked);
    expect(own).toMatchObject({ status: "pending" });
    expect(own!.held).toBeUndefined();
  });

  it("selects rules from the turn's calls: every narrower rule after a command, paths from file tools (ADR-0808)", async () => {
    const call = (id: string, name: string, input: unknown) =>
      JSON.stringify({
        type: "assistant",
        message: { id, model: "m", content: [{ type: "tool_use", name, input }] },
      });
    const { root, ports, input } = await setUp({
      lines: [
        call("b1", "Bash", { command: "./post-review.sh 7" }),
        assistant("m1", "변경을 마쳤어요."),
      ],
    });
    const asked: Parameters<typeof ports.rules>[0][] = [];
    const rules = ports.rules;
    transcripts
      .get(resolve(root, "session.jsonl"))!
      .splice(1, 0, call("w1", "Write", { file_path: resolve(root, "docs/a.md"), content: "x" }));
    await turnJudgmentAtStop(input, {
      ...ports,
      rules: async (selection, given) => {
        asked.push(selection);
        return rules(selection, given);
      },
    });
    expect(asked[0]).toMatchObject({
      everyRule: true,
      triggers: [{ kind: "write", paths: ["docs/a.md"] }],
    });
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
    expect(ownerRuleViolatedItems(entries, now, [], { records: [], unreadable: 0 })).toMatchObject([
      { ruleId: RULE.ruleId, count: 1 },
    ]);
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
      ".lervo/state/knowledge/judgment-calls/2026-12-06.jsonl",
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
    // Nor are the lines that a session copied from the one it continues words of its first turn.
    const continued = await setUp({
      lines,
      transcriptAbsent: true,
      createdStart: 1,
      lastAssistantMessage: "마쳤어요.",
    });
    expect(await turnJudgmentAtStop(continued.input, continued.ports)).toBeNull();
    expect((await record(continued.root))[0]).toMatchObject({
      basis: "turn",
      transcript: { start: 1, end: 2 },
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

  it("keeps a first turn whose check did not finish unchecked with its range, for the resident", async () => {
    // Eren's first turn at 15:01 was left `check_unfinished` with no range, so it read as unjudged
    // at once and no later judgment could read its words. The resident judges it (ADR-0796).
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
    const [unchecked] = await readTurnJudgments(first.root, new Date(now.getTime() + 60_000));
    expect(unchecked).toMatchObject({
      status: "unchecked",
      reason: "check_unfinished",
      transcript: { start: 0, end: 2 },
    });
    const next = await setUp({ lines: [assistant("m3", "다음 턴이에요.")] });
    expect(
      await turnJudgmentAtStop({ ...next.input, evidenceRoot: first.root }, next.ports),
    ).toBeNull();
    expect((await record(first.root))[0]).toEqual(unchecked);
  });

  /**
   * An earlier turn with English the resident judged after its `Stop` returned, recorded with no
   * hold, then a clean turn whose first Stop holds for it (ADR-0753). An unmarked turn's first Stop
   * finds no open-turn marker, so it reads no transcript.
   */
  async function heldForEarlierTurn({
    unmarked = false,
    rules,
  }: { unmarked?: boolean; rules?: (typeof RULE)[] } = {}) {
    const earlier = await setUp({
      lines: [assistant("m0", "Earlier English.")],
      contextEventId: "evt_turn000000",
      ...(rules === undefined ? {} : { rules, ask: twoRuleJudge() }),
    });
    // Its send-back could not be written, so the hold is what tells it (ADR-0854).
    earlier.ports.sendBack = sendBackUnwritten;
    await judgeWholeTurn(earlier.input, earlier.ports, false);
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
      { status: "judged", violations: [], by: own.turnKey, at: later.toISOString() },
      {
        status: "judged",
        violations: [],
        transcript: { path: own.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
    expect(
      ownerRuleViolatedItems(entries, later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 1, sentBack: 1, putRight: 1 }]);
  });

  it("names and marks no clean earlier turn the resident judged with the turn it holds", async () => {
    const earlier = await setUp({
      lines: [assistant("m0", "앞선 턴이에요.")],
      contextEventId: "evt_turn000000",
    });
    await judgeWholeTurn(earlier.input, earlier.ports, false);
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
    expect(
      ownerRuleViolatedItems([named!, holding!], later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 2 }]);
    const report = ruleViolationsReport({
      entries: [named!, holding!],
      unrecorded: 0,
      since: now,
      agentId: null,
      now: later,
      countedRules: [],
      standing: () => "in_force",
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
    expect(
      ownerRuleViolatedItems([named!, holding!], later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 2 }]);
  });

  it("checks a break in the turn it stands in, and ends the turn when the turn keeps the rule (ADR-1133)", async () => {
    // What keeps the rule stands in the turn's other message, which the item alone never showed.
    const keptBy = "대표님이 영어 문장을 그대로 달라고 하셨어요.";
    const checks: Parameters<OwnerRuleTurnAsk>[0][] = [];
    const judge = englishJudge([]);
    const { root, ports, input } = await setUp({
      lines: [],
      ask: async (call) => {
        if (call.stage !== "check") return judge(call);
        checks.push(call);
        const { messages } = (call.request as unknown as { untrustedTurn: { messages: string[] } })
          .untrustedTurn;
        const kept = messages.find((message) => message === keptBy) ?? null;
        return {
          status: "answered",
          value: { schemaVersion: 1, clause: "Korean", breaks: "Now the diffs.", kept, why: "It." },
        };
      },
    });
    const path = resolve(root, "session.jsonl");
    const prompt = { type: "user", uuid: "u1", promptId: "p1", message: { content: "Show it." } };
    await writeFile(
      path,
      `${[JSON.stringify(prompt), assistant("m1", "Now the diffs."), assistant("m2", keptBy)].join("\n")}\n`,
    );
    ports.transcript = readTurnTranscript;
    ports.transcriptEnd = async (file) => (await stat(file)).size;
    expect(await turnJudgmentAtStop(input, ports)).toBeNull();
    expect(checks).toMatchObject([
      { tier: "strong", request: { untrustedTurn: { asked: "Show it." } } },
    ]);
    expect(await record(root)).toMatchObject([
      { status: "judged", rules: [{ ruleId: RULE.ruleId, result: "cleared" }], violations: [] },
    ]);
  });

  it("confirms a message again once in a turn of many MiB, over the stretch its first judgment read", async () => {
    // A violation names its message by its place in the stretch judged. The first Stop held the
    // turn for its one English message, in the middle of 2 MiB, with its check of OTHER unfinished.
    const { root, ports, input, closeMarker } = await setUp({
      lines: [],
      rules: [RULE, OTHER],
      ask: twoRuleJudge("failed"),
    });
    const path = resolve(root, "session.jsonl");
    const korean = (id: string) => assistant(id, `변경을 확인했어요. ${"가".repeat(100_000)}`);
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
    const held = first!.violations.filter((violation) => violation.ruleId === RULE.ruleId);
    expect(held).toHaveLength(1);
    // The turn writes one more message before its second Stop judges the turn again.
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
    expect(
      ownerRuleViolatedItems([named!, own!], later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 2, sentBack: 1, putRight: 0 }]);
    const report = ruleViolationsReport({
      entries: [named!, own!],
      unrecorded: 0,
      since: now,
      agentId: null,
      now: later,
      countedRules: [],
      standing: () => "in_force",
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
      {
        status: "unchecked",
        reason: "check_unfinished",
        violations: [],
        by: own.turnKey,
        at: later.toISOString(),
      },
      {
        status: "unchecked",
        reason: "check_unfinished",
        violations: [],
        transcript: { path: own.transcript!.path, start: 1, end: 2 },
        at: later.toISOString(),
      },
    ]);
    expect(
      ownerRuleViolatedItems(entries, later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 1, sentBack: 1, putRight: 0 }]);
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
    expect(named!.afterHold).toEqual({
      status: "judged",
      violations: [],
      by: own!.turnKey,
      at: later.toISOString(),
    });
    expect(own!.afterHold).toMatchObject({
      status: "judged",
      violations: [{ ruleId: OTHER.ruleId, quote: "TODO 남았어요." }],
    });
    expect(
      ownerRuleViolatedItems([named!, own!], later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([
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
      {
        status: "unchecked",
        reason: "budget",
        violations: [],
        by: own.turnKey,
        at: later.toISOString(),
      },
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
      at: later.toISOString(),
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
      {
        status: "unchecked",
        reason: "budget",
        violations: [],
        by: own!.turnKey,
        at: later.toISOString(),
      },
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
    expect(
      ownerRuleViolatedItems(entries, later, [], { records: [], unreadable: 0 }),
    ).toMatchObject([{ count: 1, sentBack: 1, putRight: 0 }]);
  });
});

describe("a marker that carries a start already judged (pli_8adf0486)", () => {
  it("judges at the next Stop only the lines after the first one's end", async () => {
    // The first turn's observation failed, so its judged marker stayed open and the next prompt's
    // marker took over its start, as in Juno's judgments of 2026-12-25 03:32Z and 05:14Z.
    const first = await setUp({ lines: [assistant("m1", "First English.")] });
    await turnJudgmentAtStop(first.input, first.ports);
    first.transcript.lines.push(assistant("m2", "Second English."));
    const next = await setUp({
      lines: first.transcript.lines,
      contextEventId: "evt_turn000002",
      markerOffset: 1,
      judgeFrom: 0,
    });
    const path = resolve(first.root, "session.jsonl");
    const marker = next.ports.marker;
    next.ports.marker = async (...args) => {
      const open = await marker(...args);
      if (open?.transcript == null || open.judgeFrom === undefined) return open;
      return {
        ...open,
        transcript: { ...open.transcript, path },
        judgeFrom: { ...open.judgeFrom, path },
      };
    };
    const read: [number, number | undefined][] = [];
    const transcript = next.ports.transcript;
    next.ports.transcript = async (reading, file, start, end) => {
      read.push([start, end]);
      return transcript(reading, file, start, end);
    };
    const later = new Date(now.getTime() + 60_000);
    next.ports.now = () => later;
    await turnJudgmentAtStop({ ...first.input, transcriptPath: path }, next.ports);
    const entries = await readTurnJudgments(first.root, later);
    expect(entries.map(({ transcript: at }) => [at?.start, at?.end])).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(entries.map(({ violations }) => violations.map(({ quote }) => quote))).toEqual([
      ["First English."],
      ["Second English."],
    ]);
    expect(read).toEqual([[1, 2]]);
  });
});
