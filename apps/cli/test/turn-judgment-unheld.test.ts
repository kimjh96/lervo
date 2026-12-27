// ADR-0753: a violation recorded after its turn's first `Stop` returned, by the resident or by a
// second `Stop` that judged its turn again, is held at the session's next first `Stop`.
import { afterEach, describe, expect, it } from "vitest";

import { sha256 } from "@lervo/repository-knowledge";
import {
  readTurnJudgments,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";

import { OWNER_RULE_MAY_HAVE_ENDED, type OwnerRuleStanding } from "../src/ended-owner-rules.js";
import { turnJudgmentAtReenteredStop } from "../src/turn-judgment-after-hold.js";
import { unheldCandidates, unheldTurns } from "../src/turn-judgment-hold.js";
import { turnJudgmentAtStop } from "../src/turn-judgment-stop.js";
import { ownerRuleViolatedItems } from "../src/owner-rule-violated-attention.js";
import { formatRuleViolations, ruleViolationsReport } from "../src/rule-violations-report.js";

import {
  assistant,
  LANGUAGE,
  now,
  OTHER,
  record,
  removeRoots,
  RULE,
  setUp,
  twoRuleJudge,
} from "./turn-judgment-fixture.js";

afterEach(removeRoots);

const minutesBefore = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

const violation = (quote: string, ruleId = RULE.ruleId) => ({
  ruleId,
  kind: "message" as const,
  index: 0,
  quote,
  judgmentDigest: sha256(`judgment:${quote}`),
  checkDigest: sha256(`check:${quote}`),
});

/** A judged entry of the test session, as the resident records one after its turn ended. */
function judged(key: string, quote: string | null, extra: Partial<TurnJudgmentEntry> = {}) {
  const at = extra.at ?? minutesBefore(10);
  return {
    turnKey: key,
    at,
    updatedAt: at,
    agentId: "agt_noel",
    sessionDigest: sha256("session-1"),
    turnDigest: sha256(key),
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    rules: [
      {
        ruleId: RULE.ruleId,
        contentHash: RULE.contentHash,
        result: quote === null ? "kept" : "violated",
      },
    ],
    violations: quote === null ? [] : [violation(quote)],
    transcript: null,
    residentJudgeCalls: 1,
    ...extra,
  } satisfies TurnJudgmentEntry;
}

/** The record holds `entries`, then the session's next turn, clean, reaches its first `Stop`. */
async function nextStop(
  entries: TurnJudgmentEntry[],
  ask?: Parameters<typeof setUp>[0]["ask"],
  rules?: Parameters<typeof setUp>[0]["rules"],
  extra: Partial<Parameters<typeof setUp>[0]> = {},
) {
  const turn = await setUp({
    lines: [assistant("m1", "다음 턴이에요.")],
    ...(ask === undefined ? {} : { ask }),
    ...(rules === undefined ? {} : { rules }),
    ...extra,
  });
  await writeTurnJudgments(turn.root, entries, { now, waitMs: 1_000 });
  const reason = await turnJudgmentAtStop(turn.input, turn.ports);
  const all = await record(turn.root);
  const own = all.find((entry) => !entries.some((item) => item.turnKey === entry.turnKey))!;
  const byKey = (key: string) => all.find((entry) => entry.turnKey === key)!;
  return { ...turn, reason, own, byKey };
}

const report = (entries: readonly TurnJudgmentEntry[], at: Date) =>
  ruleViolationsReport({
    entries,
    unrecorded: 0,
    since: new Date(at.getTime() - 86_400_000),
    agentId: null,
    now: at,
    countedRules: [],
    standing: () => "in_force",
  });

describe("a violation of a rule the owner has ended (ADR-0955)", () => {
  const endedRule = (ruleId: string): OwnerRuleStanding =>
    ruleId === RULE.ruleId ? "ended" : "in_force";

  it("holds no earlier turn's break of it, and holds the next turn's break of another rule", async () => {
    const ended = [30, 20].map((minutes) =>
      judged(`turn-ended-${minutes}`, "Broken before it ended.", { at: minutesBefore(minutes) }),
    );
    const other = judged("turn-other-rule", null, {
      violations: [violation("TODO in a later turn.", OTHER.ruleId)],
    });
    const alone = await nextStop(ended, undefined, undefined, { standing: endedRule });
    expect(alone.reason).toBeNull();
    expect(alone.own.held).toBeUndefined();
    // The two oldest turns' rule ended, so they take no place from the third.
    const { reason, byKey } = await nextStop([...ended, other], undefined, undefined, {
      standing: endedRule,
    });
    expect(reason).toContain("TODO in a later turn.");
    expect(reason).not.toContain("Broken before it ended.");
    expect(reason).not.toContain(OWNER_RULE_MAY_HAVE_ENDED);
    expect(byKey(other.turnKey)).toMatchObject({ held: true, heldFor: [OTHER.ruleId] });
    for (const { turnKey } of ended) expect(byKey(turnKey).held).toBeUndefined();
  });

  it("answers at once when every earlier break is of an ended rule", async () => {
    const turn = await setUp({ lines: [assistant("m1", "다음 턴이에요.")], standing: endedRule });
    await writeTurnJudgments(turn.root, [judged("turn-ended", "Broken before.")], {
      now,
      waitMs: 1_000,
    });
    let answered = 0;
    await turnJudgmentAtStop(turn.input, turn.ports, () => (answered += 1));
    expect(answered).toBe(1);
  });

  it.each([
    ["and an earlier turn broke it too", [judged("turn-before", "Broken an earlier turn.")]],
    // Nothing else asks about the rule here, so only the turn's own break can.
    ["and no earlier turn broke it", []],
  ])("holds nothing for a rule ended while the turn is judged, %s", async (_name, earlier) => {
    let judging = false;
    const judge = twoRuleJudge();
    const { reason, own, byKey } = await nextStop(
      earlier,
      async (call) => {
        judging = true;
        return judge(call);
      },
      undefined,
      {
        lines: [assistant("m1", "All English here.")],
        standing: (ruleId) => (judging ? endedRule(ruleId) : "in_force"),
      },
    );
    expect(reason).toBeNull();
    expect(own).toMatchObject({ violations: [{ quote: "All English here." }] });
    expect(own.held).toBeUndefined();
    for (const { turnKey } of earlier) expect(byKey(turnKey).held).toBeUndefined();
  });

  it("says so in the hold when whether the rule ended could not be read", async () => {
    const { reason, byKey } = await nextStop(
      [
        judged("turn-unread", "Maybe ended.", {
          violations: [violation("Maybe ended."), violation("TODO still.", OTHER.ruleId)],
        }),
      ],
      undefined,
      undefined,
      { standing: (ruleId) => (ruleId === RULE.ruleId ? "unknown" : "in_force") },
    );
    const [ofRule, ofOther] = [RULE, OTHER].map(({ text }) =>
      reason!.split("\n\n").findIndex((part) => part.includes(text.split("\n")[1]!)),
    );
    expect(ofRule).toBeGreaterThan(-1);
    expect(ofOther).toBeGreaterThan(-1);
    // Said once, of the rule whose state is unknown.
    expect(reason!.split(OWNER_RULE_MAY_HAVE_ENDED)).toHaveLength(2);
    expect(reason).toContain(
      `${OWNER_RULE_MAY_HAVE_ENDED}\nWhat broke it:\n- In your message 1 of an earlier turn`,
    );
    expect(byKey("turn-unread")).toMatchObject({ held: true });
  });

  it("is listed as ended and awaited by no hold", () => {
    const entry = judged("turn-ended", "Broken before.", {
      afterHold: { status: "judged", violations: [violation("Broken after.")] },
    });
    const shown = (standing: OwnerRuleStanding) =>
      ruleViolationsReport({
        entries: [entry],
        unrecorded: 0,
        since: new Date(now.getTime() - 86_400_000),
        agentId: null,
        now,
        countedRules: [],
        standing: () => standing,
      });
    const ended = shown("ended");
    expect(ended.violations.map((item) => [item.ruleEnded, item.holdAwaited])).toEqual([
      [true, false],
      [true, false],
    ]);
    expect(formatRuleViolations(ended)).toContain("(not held: its rule has ended)");
    expect(formatRuleViolations(ended)).toContain(
      "(after the turn was held; not held: its rule has ended)",
    );
    const unread = shown("unknown");
    expect(unread.violations.map((item) => [item.ruleEnded, item.holdAwaited])).toEqual([
      [null, true],
      [null, true],
    ]);
    expect(formatRuleViolations(unread)).toContain("whether its rule ended is unknown");
    expect(shown("in_force").violations.map((item) => item.ruleEnded)).toEqual([false, false]);
  });
});

describe("a violation no hold reached (ADR-0753)", () => {
  it("is held at the session's next first Stop and its correction is judged at the second", async () => {
    const resident = judged("turn-resident", "Resident found English.");
    expect(report([resident], now).violations[0]).toMatchObject({
      held: false,
      holdAwaited: true,
    });
    expect(formatRuleViolations(report([resident], now))).toContain("(not held yet)");
    const { reason, own, byKey, input, ports, transcript, root, closeMarker } = await nextStop([
      resident,
    ]);
    expect(reason).toContain("Resident found English.");
    expect(reason).toContain(`your message 1 of an earlier turn that ended at ${resident.at}`);
    expect(reason).toContain(RULE.text);
    expect(own).toMatchObject({ held: true, heldFor: [], violations: [] });
    expect(own.heldBy).toBeUndefined();
    expect(byKey(resident.turnKey)).toMatchObject({
      held: true,
      heldBy: own.turnKey,
      heldFor: [RULE.ruleId],
    });
    closeMarker();
    transcript.lines.push(assistant("m2", "앞선 턴의 영어를 고쳤어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await readTurnJudgments(root, now);
    expect(entries.find((entry) => entry.turnKey === resident.turnKey)!.afterHold).toEqual({
      status: "judged",
      violations: [],
      by: own.turnKey,
      at: now.toISOString(),
    });
    expect(report(entries, now).violations).toMatchObject([
      { quote: "Resident found English.", held: true, holdAwaited: false, putRight: true },
    ]);
  });

  it("is never held again once a hold marked it", async () => {
    const held = judged("turn-held", "Held English.", { held: true });
    // What a holding turn wrote after its hold is counted on the holding turn's entry.
    const named = judged("turn-named", "Named English.", {
      held: true,
      heldBy: "turn-holder",
      afterHold: { status: "judged", violations: [violation("The holder's words.")] },
    });
    const twice = judged("turn-twice", "Twice English.", {
      held: true,
      afterHold: {
        status: "judged",
        violations: [violation("Held after already.")],
        heldBy: "turn-holder",
      },
    });
    const { reason, own, byKey } = await nextStop([held, named, twice]);
    expect(reason).toBeNull();
    expect(own.held).toBeUndefined();
    expect(byKey(held.turnKey).heldBy).toBeUndefined();
    expect(byKey(named.turnKey).afterHold!.heldBy).toBeUndefined();
    expect(byKey(twice.turnKey).afterHold!.heldBy).toBe("turn-holder");
  });

  it("leaves words a second Stop is still judging unmarked when it holds the turn's own break", async () => {
    const afterHold = { status: "pending" as const, violations: [], at: minutesBefore(0) };
    const turn = judged("turn-judging", "Own English.", { afterHold });
    const { reason, byKey } = await nextStop([turn]);
    expect(reason).toContain('"Own English."');
    expect(byKey(turn.turnKey)).toMatchObject({ held: true });
    expect(byKey(turn.turnKey).afterHold).toEqual(afterHold);
  });

  it("gives the full text of a rule the turn did not select", async () => {
    const other = judged("turn-todo", null, {
      violations: [violation("TODO in an earlier turn.", OTHER.ruleId)],
    });
    const { reason } = await nextStop([other]);
    expect(reason).toContain(OTHER.text);
    expect(reason).toContain('"TODO in an earlier turn."');
  });

  it("holds only the session's own entries, of the last day, the two oldest at a time", async () => {
    // The oldest, so only the session filter keeps it out.
    const other = judged("turn-other", "Other session.", {
      sessionDigest: sha256("session-2"),
      at: minutesBefore(40),
    });
    const old = judged("turn-old", "Two days ago.", { at: minutesBefore(25 * 60) });
    const first = judged("turn-a", "First unheld.", { at: minutesBefore(30) });
    const second = judged("turn-b", "Second unheld.", { at: minutesBefore(20) });
    const third = judged("turn-c", "Third unheld.", { at: minutesBefore(10) });
    const clean = judged("turn-clean", null, { at: minutesBefore(5) });
    const { reason, own, byKey } = await nextStop([other, old, first, second, third, clean]);
    expect(reason).toContain("First unheld.");
    expect(reason).toContain("Second unheld.");
    expect(reason).not.toContain("Third unheld.");
    expect(reason).not.toContain("Other session.");
    expect(reason).not.toContain("Two days ago.");
    for (const key of [first.turnKey, second.turnKey])
      expect(byKey(key)).toMatchObject({ held: true, heldBy: own.turnKey });
    for (const key of [other.turnKey, old.turnKey, third.turnKey, clean.turnKey]) {
      expect(byKey(key).held).toBeUndefined();
      expect(byKey(key).heldBy).toBeUndefined();
    }
    // A later turn began after the third was written and took two others, yet the session's next
    // first Stop still takes the third, so it shows as awaited, not missed; a day-old one is never held.
    const written = [old, byKey(third.turnKey), own];
    const shown = report(written, now).violations;
    expect(shown.map((item) => [item.quote, item.holdAwaited])).toEqual([["Third unheld.", true]]);
    expect(formatRuleViolations(report(written, now))).toContain("(not held yet)");
    const later = { turnKey: "turn-later", sessionDigest: own.sessionDigest };
    expect(
      unheldTurns(unheldCandidates(written, later, now), () => false).map((entry) => entry.turnKey),
    ).toEqual([third.turnKey]);
    expect(
      ruleViolationsReport({
        entries: [old],
        unrecorded: 0,
        since: new Date(now.getTime() - 2 * 86_400_000),
        agentId: null,
        now,
        countedRules: [],
        standing: () => "in_force",
      }).violations.map((item) => [item.held, item.holdAwaited]),
    ).toEqual([[false, false]]);
  });

  it("shows as awaited only what the next first Stop would hold, after-hold violations too", () => {
    // Day-old turns, one written again an hour ago and one whose correction broke a rule no hold
    // took: the hold reads the day from when each turn was written, so neither is awaited.
    const rewritten = judged("turn-rewritten", "Rewritten an hour ago.", {
      at: minutesBefore(25 * 60),
      updatedAt: minutesBefore(60),
    });
    const afterHeld = judged("turn-after-held", null, {
      at: minutesBefore(25 * 60),
      held: true,
      afterHold: { status: "judged", violations: [violation("After, a day ago.")] },
    });
    const fresh = judged("turn-after-fresh", null, {
      at: minutesBefore(30),
      held: true,
      afterHold: { status: "judged", violations: [violation("After, half an hour ago.")] },
    });
    const later = { turnKey: "turn-later", sessionDigest: rewritten.sessionDigest };
    const entries = [rewritten, afterHeld, fresh];
    expect(
      unheldTurns(unheldCandidates(entries, later, now), () => false).map((entry) => entry.turnKey),
    ).toEqual([fresh.turnKey]);
    const shown = ruleViolationsReport({
      entries,
      unrecorded: 0,
      since: new Date(now.getTime() - 2 * 86_400_000),
      agentId: null,
      now,
      countedRules: [],
      standing: () => "in_force",
    }).violations;
    expect(shown.map((item) => [item.quote, item.found, item.holdAwaited])).toEqual([
      ["Rewritten an hour ago.", "first_stop", false],
      ["After, a day ago.", "after_hold", false],
      ["After, half an hour ago.", "after_hold", true],
    ]);
  });

  it("names nothing another writer changed between its read and its write", async () => {
    const resident = judged("turn-raced", "Raced English.");
    const turn = await setUp({ lines: [assistant("m1", "다음 턴이에요.")] });
    await writeTurnJudgments(turn.root, [resident], { now, waitMs: 1_000 });
    const open = turn.ports.openAsk;
    turn.ports.openAsk = async (...args) => {
      const bound = await open(...args);
      return {
        ...bound,
        ask: async (call) => {
          // Another session's hold, or a judgment, rewrites the entry while this Stop's call runs.
          const [current] = await record(turn.root);
          if (current!.heldBy === undefined)
            await writeTurnJudgments(
              turn.root,
              [{ ...current!, held: true, heldBy: "turn-elsewhere" }],
              { now, waitMs: 1_000 },
            );
          return bound.ask(call);
        },
      };
    };
    expect(await turnJudgmentAtStop(turn.input, turn.ports)).toBeNull();
    const [raced, own] = await record(turn.root);
    expect(raced).toMatchObject({ held: true, heldBy: "turn-elsewhere" });
    expect(own!.held).toBeUndefined();
  });

  it("writes an entry that reads as unjudged back as the record stores it", async () => {
    const unfinished = judged("turn-unfinished", "Unfinished English.", {
      status: "unchecked",
      reason: "check_unfinished",
    });
    const { reason, byKey, root } = await nextStop([unfinished]);
    expect(reason).toContain("Unfinished English.");
    expect(byKey(unfinished.turnKey)).toMatchObject({ status: "unjudged", held: true });
    const stored = JSON.parse(
      await import("node:fs/promises").then(({ readFile }) =>
        readFile(`${root}/.lervo/state/knowledge/turn-judgments.json`, "utf8"),
      ),
    ) as { entries: TurnJudgmentEntry[] };
    expect(stored.entries.find((entry) => entry.turnKey === unfinished.turnKey)!.status).toBe(
      "unchecked",
    );
  });
});

describe("what a turn wrote after it was held, and an entry its own second Stop judged (ADR-0753)", () => {
  it("holds a violation written after a hold at the session's next Stop", async () => {
    const held = judged("turn-corrected", "Held English.", {
      held: true,
      afterHold: { status: "judged", violations: [violation("Still English after the hold.")] },
    });
    const before = report([held], now).violations;
    expect(before.map((item) => [item.found, item.held, item.holdAwaited])).toEqual([
      ["first_stop", true, false],
      ["after_hold", false, true],
    ]);
    const { reason, own, byKey } = await nextStop([held]);
    expect(reason).toContain(
      `your message 1 after the hold of an earlier turn that ended at ${held.at}: "Still English after the hold."`,
    );
    expect(reason).not.toContain('"Held English."');
    const marked = byKey(held.turnKey);
    expect(marked.heldBy).toBeUndefined();
    expect(marked.afterHold).toMatchObject({ heldBy: own.turnKey, heldFor: [RULE.ruleId] });
    expect(marked.heldFor).toBeUndefined();
    const after = report([marked, own], now).violations;
    expect(after.map((item) => [item.found, item.held])).toEqual([
      ["first_stop", true],
      ["after_hold", true],
    ]);
    expect(formatRuleViolations(report([marked, own], now))).toContain(
      "(after the turn was held; held at a later turn)",
    );
    // The entry's own correction still speaks for what its first hold named.
    expect(after[0]!.putRight).toBe(false);
  });

  it("judges the holding turn's words against the rule broken after the earlier hold", async () => {
    const held = judged("turn-todo-after", "Held English.", {
      held: true,
      afterHold: {
        status: "judged",
        violations: [violation("TODO left after the hold.", OTHER.ruleId)],
      },
    });
    const { reason, own, input, ports, transcript, root, closeMarker } = await nextStop(
      [held],
      twoRuleJudge(),
    );
    expect(reason).toContain(OTHER.text);
    closeMarker();
    // Korean, so it keeps the turn's own rule, and it leaves a TODO marker again.
    transcript.lines.push(assistant("m2", "TODO 표시를 또 남겼어요."));
    await turnJudgmentAtReenteredStop(input, ports);
    const holder = (await readTurnJudgments(root, now)).find(
      (entry) => entry.turnKey === own.turnKey,
    )!;
    expect(holder.afterHold).toMatchObject({
      status: "judged",
      violations: [{ ruleId: OTHER.ruleId, quote: "TODO 표시를 또 남겼어요." }],
    });
  });

  it("reads the holding turn's correction for an entry whose own second Stop had written one", async () => {
    // A turn held by another check: its second Stop judged it again, found the violation, and
    // recorded what it wrote after as its `afterHold`, holding nothing.
    const rejudged = judged("turn-rejudged", "Found at the second Stop.", {
      afterHold: { status: "judged", violations: [] },
    });
    const { reason, own, byKey, input, ports, transcript, root, closeMarker } = await nextStop([
      rejudged,
    ]);
    expect(reason).toContain("Found at the second Stop.");
    const marked = byKey(rejudged.turnKey);
    expect(marked).toMatchObject({
      held: true,
      heldBy: own.turnKey,
      afterHold: { status: "judged", violations: [], heldBy: own.turnKey },
    });
    // Before the holding turn's second Stop, the entry's correction is not judged yet.
    expect(report([marked, own], now).violations[0]!.putRight).toBeNull();
    closeMarker();
    transcript.lines.push(assistant("m2", "Still not Korean."));
    await turnJudgmentAtReenteredStop(input, ports);
    const entries = await readTurnJudgments(root, now);
    const holder = entries.find((entry) => entry.turnKey === own.turnKey)!;
    expect(holder.afterHold).toMatchObject({
      status: "judged",
      violations: [{ quote: "Still not Korean." }],
    });
    // The entry keeps its own earlier `afterHold`; the holding turn's speaks for the hold.
    expect(entries.find((entry) => entry.turnKey === rejudged.turnKey)!.afterHold).toEqual({
      status: "judged",
      violations: [],
      heldBy: own.turnKey,
      heldFor: [],
    });
    expect(
      report(entries, now).violations.filter((item) => item.found === "first_stop"),
    ).toMatchObject([{ quote: "Found at the second Stop.", held: true, putRight: false }]);
    expect(ownerRuleViolatedItems(entries, now, [], { records: [], unreadable: 0 })).toMatchObject([
      { sentBack: 1, putRight: 0 },
    ]);
  });
});

describe("a break of the conversation language, counted and never held (ADR-0770)", () => {
  const counted = (entries: readonly TurnJudgmentEntry[]) =>
    ruleViolationsReport({
      entries,
      unrecorded: 0,
      since: new Date(now.getTime() - 86_400_000),
      agentId: null,
      now,
      countedRules: [LANGUAGE.ruleId],
      standing: () => "in_force",
    });

  it("records the turn's own break with no hold and no mark, and shows it counted", async () => {
    const turn = await setUp({
      lines: [assistant("m1", "This is English.")],
      ask: twoRuleJudge(),
      rules: [LANGUAGE],
    });
    expect(await turnJudgmentAtStop(turn.input, turn.ports)).toBeNull();
    const [own] = await record(turn.root);
    expect(own!.violations.map((item) => item.ruleId)).toEqual([LANGUAGE.ruleId]);
    expect(own!.held).toBeUndefined();
    const shown = counted([own!]);
    expect(shown.violations).toMatchObject([{ counted: true, held: false, holdAwaited: false }]);
    expect(formatRuleViolations(shown)).toContain("(counted, not held)");
    // The session's next first Stop takes nothing from it either.
    const { reason, byKey } = await nextStop([own!], undefined, [LANGUAGE]);
    expect(reason).toBeNull();
    expect(byKey(own!.turnKey).held).toBeUndefined();
  });

  it("still holds another rule the same turn broke, naming only that rule", async () => {
    const turn = await setUp({
      lines: [assistant("m1", "TODO in English.")],
      ask: twoRuleJudge(),
      rules: [LANGUAGE, OTHER],
    });
    const reason = await turnJudgmentAtStop(turn.input, turn.ports);
    expect(reason).toContain(OTHER.text);
    expect(reason).not.toContain(LANGUAGE.text);
    const [own] = await record(turn.root);
    expect(own!.violations.map((item) => item.ruleId).sort()).toEqual(
      [LANGUAGE.ruleId, OTHER.ruleId].sort(),
    );
    expect(own!.held).toBe(true);
    expect(own!.heldFor).toEqual([OTHER.ruleId]);
  });

  it("leaves an unheld language break to the count, and never lets it take a hold's place", async () => {
    // Two older turns broke only the language rule; the newest broke another rule. Before
    // ADR-0770 the two oldest took the hold and the other rule waited.
    const first = judged("turn-first", "First English.", { at: minutesBefore(30) });
    const second = judged("turn-second", "Second English.", { at: minutesBefore(20) });
    const todo = judged("turn-todo", null, {
      at: minutesBefore(10),
      violations: [
        violation("TODO here.", OTHER.ruleId),
        violation("TODO there.", OTHER.ruleId),
        violation("And English."),
      ],
    });
    const later = { turnKey: "turn-later", sessionDigest: first.sessionDigest };
    const entries = [first, second, todo];
    expect(
      unheldTurns(
        unheldCandidates(entries, later, now),
        ({ ruleId }) => ruleId === LANGUAGE.ruleId,
      ).map((entry) => entry.turnKey),
    ).toEqual([todo.turnKey]);
    const { reason, byKey } = await nextStop(entries, undefined, [LANGUAGE]);
    expect(reason).toContain('"TODO here."');
    expect(reason).not.toContain("English.");
    expect(byKey(first.turnKey).held).toBeUndefined();
    expect(byKey(second.turnKey).held).toBeUndefined();
    expect(byKey(todo.turnKey)).toMatchObject({ held: true, heldFor: [OTHER.ruleId] });
    expect(counted([first]).violations).toMatchObject([{ counted: true, holdAwaited: false }]);
  });

  it("shows a language break on a turn held for another rule as counted, never put right", () => {
    // The hold named only the TODO, and the turn's correction kept both rules.
    const held = judged("turn-held", null, {
      held: true,
      violations: [violation("TODO here.", OTHER.ruleId), violation("And English.")],
      afterHold: { status: "judged", violations: [] },
    });
    // Another turn, held before, wrote English after its hold, and no hold takes that.
    const after = judged("turn-after", "Held English.", {
      held: true,
      afterHold: { status: "judged", violations: [violation("English after the hold.")] },
    });
    const shown = counted([held, after]);
    expect(shown.violations).toMatchObject([
      { quote: "TODO here.", held: true, counted: false, putRight: true },
      {
        quote: "And English.",
        held: false,
        counted: true,
        holdAwaited: false,
        putRight: null,
        correctionUnchecked: null,
      },
      { quote: "Held English.", found: "first_stop", held: false, counted: true, putRight: null },
      {
        quote: "English after the hold.",
        found: "after_hold",
        held: false,
        counted: true,
        holdAwaited: false,
      },
    ]);
    const text = formatRuleViolations(shown);
    expect(text).toContain('"TODO here." (held, put right)');
    expect(text).toContain('"And English." (counted, not held)');
    expect(text).toContain(
      '"English after the hold." (after the turn was held; counted, not held)',
    );
    expect(text).not.toContain("could not be read");
  });

  it("never shows a language break written after a hold as held, though a later hold took the turn", () => {
    // A later turn's hold took this turn's after-hold TODO; the English beside it stays counted.
    const after = judged("turn-after", null, {
      held: true,
      violations: [violation("TODO here.", OTHER.ruleId)],
      afterHold: {
        status: "judged",
        heldBy: "turn-later",
        violations: [violation("TODO after.", OTHER.ruleId), violation("English after the hold.")],
      },
    });
    const shown = counted([after]);
    expect(shown.violations.filter((item) => item.found === "after_hold")).toMatchObject([
      { quote: "TODO after.", held: true, counted: false },
      { quote: "English after the hold.", held: false, counted: true, holdAwaited: false },
    ]);
    const text = formatRuleViolations(shown);
    expect(text).toContain('"TODO after." (after the turn was held; held at a later turn)');
    expect(text).toContain(
      '"English after the hold." (after the turn was held; counted, not held)',
    );
  });

  it("names an unjudged correction only for the rule the hold named", () => {
    const held = judged("turn-held", null, {
      held: true,
      violations: [violation("TODO here.", OTHER.ruleId), violation("And English.")],
      afterHold: { status: "unchecked", reason: "budget", violations: [] },
    });
    const shown = counted([held]);
    expect(shown.violations).toMatchObject([
      { quote: "TODO here.", held: true, putRight: null, correctionUnchecked: "budget" },
      { quote: "And English.", held: false, counted: true, correctionUnchecked: null },
    ]);
    const text = formatRuleViolations(shown);
    expect(text).toContain('"TODO here." (held, correction not judged: budget)');
    expect(text).toContain('"And English." (counted, not held)');
  });

  it("says the counted rules are unknown when the rules could not be read", () => {
    const shown = ruleViolationsReport({
      entries: [judged("turn-english", "English.")],
      unrecorded: 0,
      since: new Date(now.getTime() - 86_400_000),
      agentId: null,
      now,
      countedRules: null,
      standing: () => "in_force",
    });
    expect(shown.violations).toMatchObject([{ counted: false, holdAwaited: true }]);
    expect(formatRuleViolations(shown)).toMatch(/^rules_unreadable: The rules could not be read/mu);
    expect(formatRuleViolations({ ...shown, deliveries: null })).toMatch(
      /^rule_deliveries_unreadable: Rule deliveries could not be read/mu,
    );
  });

  it("takes no turn whose only unheld break after its hold is a language break", () => {
    const after = judged("turn-after", "TODO here.", {
      held: true,
      violations: [violation("TODO here.", OTHER.ruleId)],
      afterHold: { status: "judged", violations: [violation("English after the hold.")] },
    });
    const later = { turnKey: "turn-later", sessionDigest: after.sessionDigest };
    const candidates = unheldCandidates([after], later, now);
    expect(candidates.map((entry) => entry.turnKey)).toEqual([after.turnKey]);
    expect(unheldTurns(candidates, ({ ruleId }) => ruleId === LANGUAGE.ruleId)).toEqual([]);
  });

  it("marks an unheld turn's language break unheld when a hold takes only what it wrote after", async () => {
    // Its own break is the language rule's; its second Stop found a TODO it wrote after.
    const rejudged = judged("turn-rejudged", "English first.", {
      afterHold: {
        status: "judged",
        violations: [violation("TODO after.", OTHER.ruleId), violation("English after.")],
      },
    });
    const { reason, own, byKey } = await nextStop([rejudged], undefined, [LANGUAGE]);
    expect(reason).toContain('"TODO after."');
    expect(reason).not.toContain("English first.");
    const marked = byKey(rejudged.turnKey);
    expect(marked.held).toBeUndefined();
    expect(marked.heldBy).toBeUndefined();
    expect(marked.afterHold).toMatchObject({
      heldBy: own.turnKey,
      heldFor: [OTHER.ruleId],
    });
  });

  it("shows as held only the rules the hold named", () => {
    // Neither rule is counted only, as when a send-back at a tool call took the other break.
    const entry = judged("turn-held", null, {
      held: true,
      heldFor: [OTHER.ruleId],
      violations: [violation("TODO here.", OTHER.ruleId), violation("English here.")],
      afterHold: {
        status: "judged",
        heldBy: "turn-later",
        heldFor: [LANGUAGE.ruleId],
        violations: [violation("TODO after.", OTHER.ruleId), violation("English after.")],
      },
    });
    expect(report([entry], now).violations.map(({ quote, held }) => [quote, held])).toEqual([
      ["TODO here.", true],
      ["English here.", false],
      ["TODO after.", false],
      ["English after.", true],
    ]);
  });

  it("never counts a language break as sent back on the attention line", () => {
    const held = judged("turn-held", null, {
      held: true,
      heldFor: [OTHER.ruleId],
      violations: [violation("TODO here.", OTHER.ruleId), violation("And English.")],
    });
    const items = ownerRuleViolatedItems([held], now, [LANGUAGE.ruleId], {
      records: [],
      unreadable: 0,
    });
    expect(items.map((item) => [item.ruleId, item.sentBack, item.counted])).toEqual(
      [
        [LANGUAGE.ruleId, 0, true],
        [OTHER.ruleId, 1, undefined],
      ].sort(([left], [right]) => String(left).localeCompare(String(right))),
    );
  });
});
