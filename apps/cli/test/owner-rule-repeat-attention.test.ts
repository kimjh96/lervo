import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { TURN_PROMISE_REQUIREMENT_ID } from "@lervo/repository-knowledge";
import {
  noteUnrecordedTurnJudgment,
  ownerRuleRepeats,
  TURN_JUDGMENT_RECORD_PATH,
  writeTurnJudgments,
  type TurnJudgmentEntry,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  OWNER_RULE_REPEATS_UNREAD,
  ownerRuleRepeatedItems,
  ownerRuleRepeatPromptLine,
  ownerRuleRepeatPromptLines,
} from "../src/owner-rule-repeat-attention.js";
import { parseHostFollowArguments } from "../src/host-follow-arguments.js";
import {
  ownerRuleTurnStep,
  readOwnerRuleTurnAttention,
  TURN_JUDGMENTS_UPGRADE_COMMAND,
  turnJudgmentsUnreadableItem,
} from "../src/turn-judgment-attention.js";
import type { TerminalWorkSession } from "../src/terminal-work-context.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const LANGUAGE = "rule_c57d";
const now = new Date("2026-12-06T15:00:00.000Z");

function turn(agentId: string, at: string, ruleId: string, quote: string): TurnJudgmentEntry {
  return {
    turnKey: `turn:${agentId}:${at}`,
    at,
    updatedAt: at,
    agentId,
    sessionDigest: "sha256:s",
    turnDigest: `sha256:${at}`,
    provider: "claude",
    judge: { provider: "claude", model: "haiku" },
    status: "judged",
    rules: [{ ruleId, contentHash: "sha256:r", result: "violated" }],
    violations: [
      {
        ruleId,
        kind: "message",
        index: 0,
        quote,
        judgmentDigest: "sha256:j",
        checkDigest: "sha256:c",
      },
    ],
    transcript: null,
  };
}

const entries = [
  turn("agt_juno", "2026-12-06T13:50:53.902Z", LANGUAGE, "Reading the hook first."),
  turn("agt_juno", "2026-12-06T13:52:04.569Z", LANGUAGE, "Now the tests."),
  turn("agt_juno", "2026-12-06T14:16:15.385Z", LANGUAGE, "Pushing the fix."),
  turn("agt_juno", "2026-12-06T14:26:16.842Z", LANGUAGE, "Next item."),
  turn("agt_mira", "2026-12-06T14:04:40.454Z", LANGUAGE, "Checking the layout."),
  turn("agt_mira", "2026-12-06T14:16:22.505Z", LANGUAGE, "Sending the mock."),
  turn("agt_orin", "2026-12-06T14:29:25.614Z", LANGUAGE, "Approved."),
  turn("agt_sena", "2026-12-06T13:00:00.000Z", TURN_PROMISE_REQUIREMENT_ID, "I will watch CI."),
  turn("agt_sena", "2026-12-06T13:30:00.000Z", TURN_PROMISE_REQUIREMENT_ID, "Next I merge it."),
  turn("agt_sena", "2026-12-06T14:00:00.000Z", TURN_PROMISE_REQUIREMENT_ID, "Then I release."),
];

const session = (agentId: string | null): TerminalWorkSession => ({
  agent: Promise.resolve(
    agentId === null ? null : ({ agentId } as Awaited<TerminalWorkSession["agent"]>),
  ),
  digest: "sha256:s",
});

describe("owner_rule_repeated (ADR-0744)", () => {
  it("names each agent and rule at the third step to the owner, asking for nothing", async () => {
    const items = await ownerRuleRepeatedItems(entries, now, "store");
    expect(items.map((item) => [item.agentId, item.ruleId, item.count])).toEqual([
      ["agt_juno", LANGUAGE, 4],
      ["agt_sena", TURN_PROMISE_REQUIREMENT_ID, 3],
    ]);
    expect(items[0]).toEqual({
      schemaVersion: 1,
      kind: "owner_rule_repeated",
      itemId: `owner_rule_repeated:agt_juno:${LANGUAGE}`,
      state: "observed",
      actionOwner: "user",
      requiresUserAction: false,
      blocking: false,
      agentId: "agt_juno",
      ruleId: LANGUAGE,
      count: 4,
      firstAt: "2026-12-06T13:50:53.902Z",
      newestAt: "2026-12-06T14:26:16.842Z",
      newestQuote: "Next item.",
      instruction: expect.stringContaining(
        `agt_juno broke owner rule ${LANGUAGE} in 4 turns of the last day`,
      ),
    });
    expect(items[0]!.instruction).toContain("raises a normal rule to required");
    // A turn's promise is Lervo's requirement, not an owner rule, so nothing raises it.
    expect(items[1]!.instruction).toContain("ended a turn promising work");
    expect(items[1]!.instruction).not.toContain("required");
    expect(ownerRuleTurnStep(items[0]!)).toEqual({
      actor: "owner",
      consequence: null,
      waitingSince: null,
      recommendation: expect.stringMatching(/^None asked: agt_juno keeps breaking rule_c57d/u),
      inspectCommand: "lervo knowledge rules violations --agent agt_juno",
    });
    // It clears once the day holds fewer than three of the agent's turns.
    expect(
      await ownerRuleRepeatedItems(entries, new Date("2026-12-07T13:53:00.000Z"), "store"),
    ).toEqual([]);
  });

  it("says a rule is raised only when the store holds the project's owner rules", async () => {
    const [kept] = await ownerRuleRepeatedItems(entries, now, "repository");
    expect(kept!.instruction).toContain("still in the repository");
    expect(kept!.instruction).toContain("raises nothing");
    expect(kept!.instruction).not.toContain("raises a normal rule");
    const [unread] = await ownerRuleRepeatedItems(entries, now, null);
    expect(unread!.instruction).toContain("could not read who holds the project's owner rules");
    expect(unread!.instruction).not.toContain("raises a normal rule");
  });

  it("is read with the other turn items of the repository", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-rule-repeat-"));
    roots.push(root);
    await writeTurnJudgments(root, entries, { now, waitMs: 1000 });
    const kinds = (await readOwnerRuleTurnAttention(root, now)).map((item) => item.kind);
    expect(kinds.filter((kind) => kind === "owner_rule_repeated")).toHaveLength(2);
    expect(kinds).toContain("owner_rule_violated");
  });
});

describe("a turn judgment record that cannot be read (ADR-0757)", () => {
  it("is the owner's item with the unrecorded turns, never the items of an empty record", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-rule-repeat-"));
    roots.push(root);
    const file = resolve(root, TURN_JUDGMENT_RECORD_PATH);
    await mkdir(resolve(file, ".."), { recursive: true });
    await writeFile(file, "{torn");
    await noteUnrecordedTurnJudgment(root, {
      at: "2026-12-06T14:00:00.000Z",
      sessionDigest: "sha256:s",
      agentId: "agt_juno",
    });
    const items = await readOwnerRuleTurnAttention(root, now);
    expect(items.map((item) => item.kind)).toEqual([
      "turn_judgments_unreadable",
      "rule_compliance_unchecked",
    ]);
    expect(items[0]).toMatchObject({
      state: "action_required",
      actionOwner: "user",
      requiresUserAction: true,
      path: TURN_JUDGMENT_RECORD_PATH,
      reason: "json",
    });
    expect(items[1]).toMatchObject({ unchecked: 0, unjudged: 0, unrecorded: 1 });
    expect(ownerRuleTurnStep(items[0]!)).toMatchObject({
      actor: "owner",
      consequence: "owner_host_file",
    });
  });

  it("asks the owner to upgrade before anything else when a newer CLI may have written it", () => {
    for (const reason of ["shape", "entry"] as const) {
      const item = turnJudgmentsUnreadableItem(reason);
      const step = ownerRuleTurnStep(item);
      for (const text of [item.instruction, step.recommendation]) {
        // Moving the record aside would drop the newer CLI's judgments.
        expect({ reason, text }).toMatchObject({
          text: expect.stringContaining("lervo host upgrade"),
        });
        expect(text.indexOf("lervo host upgrade")).toBeLessThan(text.indexOf("repair"));
        expect(text).toContain("do not move it aside");
        expect(text).not.toMatch(/or move it aside/u);
        // The command it names is the one the owner runs, so it must parse as it is written.
        expect(text).toContain(`\`${TURN_JUDGMENTS_UPGRADE_COMMAND}\``);
      }
    }
    // `lervo host` sends an `upgrade` with `--follow` to the follow parser; the command installs
    // the newest release once, and needs no value the owner would have to fill in.
    const [lervo, host, ...args] = TURN_JUDGMENTS_UPGRADE_COMMAND.split(" ");
    expect([lervo, host, args[0], args.includes("--follow")]).toEqual([
      "lervo",
      "host",
      "upgrade",
      true,
    ]);
    expect(parseHostFollowArguments(args.slice(1))).toEqual({
      mode: { kind: "run", once: true },
      apply: true,
      json: false,
    });
    for (const reason of ["file", "json"] as const) {
      const item = turnJudgmentsUnreadableItem(reason);
      expect(item.instruction).toContain("until you repair it or move it aside");
      expect(ownerRuleTurnStep(item).recommendation).toBe(
        `Repair ${TURN_JUDGMENT_RECORD_PATH} or move it aside; Lervo starts a new record when it is gone`,
      );
      expect(item.instruction).not.toContain("upgrade");
    }
  });
});

describe("the second step in an agent's prompt (ADR-0744)", () => {
  it("gives a session's agent its repeats from the second step, newest quotes first", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-rule-repeat-"));
    roots.push(root);
    await writeTurnJudgments(root, entries, { now, waitMs: 1000 });

    const [mira] = await ownerRuleRepeatPromptLines(root, session("agt_mira"), now);
    expect(mira).toBe(
      `Lervo (ADR-0744): you broke owner rule ${LANGUAGE} in 2 turns of the last day, as turn judgments confirmed: 2026-12-06T14:16:22.505Z "Sending the mock." (no transcript recorded); 2026-12-06T14:04:40.454Z "Checking the layout." (no transcript recorded). Keep it in this turn. Read it with \`lervo knowledge rules show ${LANGUAGE}\`.`,
    );
    // Three quotes at most, the oldest left out.
    const [juno] = await ownerRuleRepeatPromptLines(root, session("agt_juno"), now);
    expect(juno).toContain("in 4 turns");
    expect(juno).toContain('"Next item."');
    expect(juno).not.toContain("Reading the hook first.");
    const [sena] = await ownerRuleRepeatPromptLines(root, session("agt_sena"), now);
    expect(sena).toContain("Give each promise a record with `lervo work assign`.");
    // A first violation is the hold's alone; a session no agent runs is shown none.
    expect(await ownerRuleRepeatPromptLines(root, session("agt_orin"), now)).toEqual([]);
    expect(await ownerRuleRepeatPromptLines(root, session(null), now)).toEqual([]);
    expect(await ownerRuleRepeatPromptLines(root, undefined, now)).toEqual([]);

    // A record that cannot be read is said so, never read as an agent without repeats.
    await writeFile(resolve(root, ".lervo/state/knowledge/turn-judgments.json"), "{not json");
    expect(await ownerRuleRepeatPromptLines(root, session("agt_orin"), now)).toEqual([
      OWNER_RULE_REPEATS_UNREAD,
    ]);
    expect(await ownerRuleRepeatPromptLines(root, session(null), now)).toEqual([]);
  });

  it("names the transcript and bytes each quote was read from, and a transcript that is gone", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-rule-repeat-"));
    roots.push(root);
    const kept = resolve(root, "kept-session.jsonl");
    await writeFile(kept, "{}\n");
    const gone = resolve(root, "gone-session.jsonl");
    const read = (entry: TurnJudgmentEntry, path: string, start: number): TurnJudgmentEntry => ({
      ...entry,
      transcript: { path, start, end: start + 40 },
    });
    const turns = [
      read(turn("agt_juno", "2026-12-06T13:50:00.000Z", LANGUAGE, "First."), gone, 100),
      read(turn("agt_juno", "2026-12-06T13:52:00.000Z", LANGUAGE, "Second."), kept, 200),
      turn("agt_juno", "2026-12-06T13:54:00.000Z", LANGUAGE, "Third."),
    ];
    await writeTurnJudgments(root, turns, { now, waitMs: 1000 });

    const [line] = await ownerRuleRepeatPromptLines(root, session("agt_juno"), now);
    expect(line).toContain(
      'confirmed: 2026-12-06T13:54:00.000Z "Third." (no transcript recorded); 2026-12-06T13:52:00.000Z "Second." (kept-session.jsonl bytes 200-240); 2026-12-06T13:50:00.000Z "First." (gone-session.jsonl bytes 100-140, file gone).',
    );

    // The owner's item names where its newest quote is, gone or not.
    const newestGone = [...turns.slice(0, 2), read(turns[2]!, gone, 300)];
    const [goneItem] = await ownerRuleRepeatedItems(newestGone, now, "store");
    expect(goneItem!.instruction).toContain(
      'the newest: "Third." (gone-session.jsonl bytes 300-340, file gone).',
    );
    const newestKept = [...turns.slice(0, 2), read(turns[2]!, kept, 300)];
    const [keptItem] = await ownerRuleRepeatedItems(newestKept, now, "store");
    expect(keptItem!.instruction).toContain(
      'the newest: "Third." (kept-session.jsonl bytes 300-340).',
    );
  });

  it("cuts a long quote", () => {
    const long = "x".repeat(400);
    const [repeat] = ownerRuleRepeats(
      [
        turn("agt_juno", "2026-12-06T13:50:00.000Z", LANGUAGE, "short"),
        turn("agt_juno", "2026-12-06T13:52:00.000Z", LANGUAGE, long),
      ],
      now,
    );
    const line = ownerRuleRepeatPromptLine(repeat!);
    expect(line).toContain(`"${"x".repeat(159)}…"`);
    expect(line).not.toContain("x".repeat(160));
  });
});
