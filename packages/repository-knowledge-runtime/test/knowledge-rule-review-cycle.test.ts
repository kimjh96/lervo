// The rule review in the resident (rule lifecycle, "The rule review"): what a survey names is
// checked on its own, only a check changes a rule, and nothing is asked twice about the same words
// and the same evidence.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { changeKnowledgeRule, readKnowledgeRuleProfile } from "../src/knowledge-rule-changes.js";
import { knowledgeRuleRelationsNow } from "../src/knowledge-rule-relations-now.js";
import { knowledgeRulesTakenBack } from "../src/knowledge-rule-taken-back.js";
import { readKnowledgeContent, readKnowledgeStore } from "../src/knowledge-store.js";
import {
  readKnowledgeRuleReviewState,
  updateKnowledgeRuleReviewState,
} from "../src/knowledge-rule-review-state.js";
import {
  DEFERRED,
  reading,
  reviewScene,
  ruleId,
  ruleText,
  UNANSWERED,
  type ReviewScene,
} from "./knowledge-rule-review-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let home = "";
let scene: ReviewScene;
beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-rule-review-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
  scene = await reviewScene(roots, home);
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const [OLDER, NEWER, OTHER] = [ruleId("c"), ruleId("b"), ruleId("d")];
const TABS = "Indent every file with tabs.";
const WIDTH = "Keep each line under one hundred characters.";
const SPACES = "Indent every file with spaces.";
const COLOR = "Paint every button with the brand color.";
const DAY = (day: number, hour = 0) => new Date(Date.UTC(2026, 5, day, hour)).toISOString();

const survey = (
  overlaps: [string, string, string?][] = [],
  endings: Record<string, unknown>[] = [],
) => ({
  schemaVersion: 1,
  overlaps: overlaps.map(([first, second, relation = "contradicts"]) => ({
    first,
    second,
    relation,
  })),
  endings,
});
const pair = (relation: string, olderRemains: string[] = []) => ({
  schemaVersion: 2,
  sharedScope: true,
  relation,
  citations: [
    { rule: "older", sentence: TABS },
    { rule: "newer", sentence: SPACES },
  ],
  olderRemains,
});

const twoRules = async (olderText = ruleText("Tabs", TABS, WIDTH)) => {
  await scene.state(OLDER, olderText, DAY(1));
  await scene.state(NEWER, ruleText("Spaces", SPACES), DAY(2));
};
/** Surveys once, naming the two rules, so the next cycle checks them. */
const named = async (olderText?: string) => {
  await twoRules(olderText);
  await scene.cycle({ survey: () => survey([[NEWER, OLDER]]) }, DAY(3));
  scene.asked.length = 0;
};

describe("two standing rules", () => {
  it("ends the one stated first when the later one reverses all of it, whichever the survey names first", async () => {
    await named(ruleText("Tabs", TABS));
    expect(await scene.cycle({ pair: () => pair("contradict") }, DAY(3, 1))).toMatchObject({
      status: "completed",
      calls: 1,
      changed: 1,
      waiting: 0,
    });
    expect(await scene.profile(OLDER)).toMatchObject({ state: "superseded", supersededBy: NEWER });
    expect(await scene.profile(NEWER)).toMatchObject({ state: "active" });
    const states = await scene.store(async (store) =>
      store.events.list({ afterSeq: 0, limit: 500, types: ["knowledge.rule.state_changed"] }),
    );
    expect(states.at(-1)!.payload).toMatchObject({
      ruleId: OLDER,
      toState: "superseded",
      reason: "conflict_check",
      supersededBy: NEWER,
    });
  });

  it("marks only the reversed sentence when the older rule still asks for something", async () => {
    await named();
    await scene.cycle({ pair: () => pair("contradict", [WIDTH]) }, DAY(3, 1));
    expect(await scene.profile(OLDER)).toMatchObject({
      state: "active",
      replacedParts: [{ sentences: [TABS] }],
    });
    expect(await scene.profile(NEWER)).toMatchObject({ partlyReplaces: [OLDER] });
    // Both texts are as they were, so the same question is not asked again.
    expect(await scene.cycle({ survey: () => survey() }, DAY(5))).toMatchObject({ calls: 1 });
    expect(await scene.cycle({}, DAY(9))).toEqual({ status: "idle" });
    expect(scene.asked).toHaveLength(2);
  });

  it("tells the next check which sentences no longer hold", async () => {
    await named();
    await scene.cycle({ pair: () => pair("contradict", [WIDTH]) }, DAY(3, 1));
    await scene.state(OTHER, ruleText("Any width", "Lines may be as long as they need."), DAY(4));
    await scene.cycle({ survey: () => survey([[OLDER, OTHER]]) }, DAY(5));
    await scene.cycle({ pair: () => pair("unrelated") }, DAY(5, 1));
    const { olderRule } = scene.asked.at(-1) as unknown as { olderRule: { text: string } };
    expect(olderRule.text).toContain(WIDTH);
    expect(olderRule.text.split(TABS)).toHaveLength(3);
  });

  it("merges a repeat only when nothing of the older rule is left", async () => {
    await named();
    await scene.cycle({ pair: () => pair("repeat", [WIDTH]) }, DAY(3, 1));
    expect((await scene.profile(OLDER)).replacedParts).toBeUndefined();
    expect((await readKnowledgeRuleReviewState(scene.root)).overlaps[0]!.checked).toMatchObject({
      outcome: "repeats_in_part",
      failures: 0,
    });
  });

  it("asks nothing when the statement times cannot tell which came first", async () => {
    await scene.state(OLDER, ruleText("Tabs", TABS), DAY(1));
    await scene.state(NEWER, ruleText("Spaces", SPACES), DAY(1));
    await scene.cycle({ survey: () => survey([[NEWER, OLDER]]) }, DAY(3));
    expect(await scene.cycle({}, DAY(3, 1))).toMatchObject({ calls: 0, changed: 0, waiting: 0 });
    expect(await scene.profile(OLDER)).toMatchObject({ state: "active" });
  });

  it("leaves a rule alone that the owner took back", async () => {
    await named(ruleText("Tabs", TABS));
    await scene.cycle({ pair: () => pair("contradict") }, DAY(3, 1));
    // A survey of the set without it drops the pair, so the next one names it as new.
    await scene.state(OTHER, ruleText("Color", COLOR), DAY(4));
    await scene.cycle({ survey: () => survey() }, DAY(4, 1));
    await scene.store((store) =>
      changeKnowledgeRule(store, {
        ruleId: OLDER,
        request: {
          kind: "state",
          toState: "active",
          reason: "restored",
          by: "owner",
          evidenceRefs: [],
        },
        now: new Date(DAY(4, 2)),
      }),
    );
    await scene.cycle({ survey: () => survey([[NEWER, OLDER]]) }, DAY(5, 1));
    expect(await scene.cycle({}, DAY(5, 2))).toMatchObject({ calls: 0, changed: 0 });
    expect((await readKnowledgeRuleReviewState(scene.root)).overlaps).toMatchObject([
      { checked: { outcome: "taken_back" } },
    ]);
    expect(await scene.profile(OLDER)).toMatchObject({ state: "active" });
  });

  it("reads what the owner took back only once, and all of it for a store it is not kept for", async () => {
    await scene.state(OLDER, ruleText("Tabs", TABS), DAY(1));
    await scene.store(async (store) => {
      const lists: number[] = [];
      const read = () => {
        const events = new Proxy(store.events, {
          get: (target, name) => {
            const value: unknown = Reflect.get(target, name);
            if (typeof value !== "function") return value;
            return (...args: unknown[]) => {
              if (name === "list") lists.push((args[0] as { afterSeq: number }).afterSeq);
              return Reflect.apply(value, target, args) as unknown;
            };
          },
        });
        return knowledgeRulesTakenBack(
          scene.root,
          { ...store, events } as typeof store,
          readKnowledgeStore(store),
        );
      };
      const change = (toState: "retired" | "active", reason: "owner_said" | "restored") =>
        changeKnowledgeRule(store, {
          ruleId: OLDER,
          request: { kind: "state", toState, reason, by: "owner", evidenceRefs: [] },
          now: new Date(DAY(2)),
        });
      await change("retired", "owner_said");
      expect(await read()).toEqual(new Set());
      await change("active", "restored");
      expect(await read()).toEqual(new Set([OLDER]));
      expect(await read()).toEqual(new Set([OLDER]));
      expect(lists[0]).toBe(0);
      expect(lists[1]).toBeGreaterThan(0);
      expect(lists[2]).toBeGreaterThan(lists[1]!);
      const kept = resolve(scene.root, ".lervo/state/knowledge/rule-taken-back.json");
      const ahead = { schemaVersion: 1, afterSeq: 1_000_000, restored: {} };
      await writeFile(kept, JSON.stringify(ahead));
      expect(await read()).toEqual(new Set([OLDER]));
      expect(lists[3]).toBe(0);
    });
  });

  it("changes nothing when the owner restates a rule while it is being judged", async () => {
    await named(ruleText("Tabs", TABS));
    const restated = async () => {
      await scene.state(NEWER, ruleText("Color", COLOR), DAY(3, 1));
      return pair("contradict");
    };
    expect(await scene.cycle({ pair: restated }, DAY(3, 2))).toMatchObject({ changed: 0 });
    expect(await scene.profile(OLDER)).toMatchObject({ state: "active" });
  });
});

describe("a rule that asks for something that ends", () => {
  const REMOVE = "Remove the legacyMode switch from the hooks.";
  const KEEP = "Never add a second path beside it.";
  const ending = (quote = REMOVE, endsOn: string | null = null, probes = ["legacyMode"]) => ({
    rule: OLDER,
    quote,
    endsWhen: "The switch is gone from the code.",
    endsOn,
    probes,
  });
  const ended = (facts: string[], remains: string[] = [], title = "Remove the switch") => ({
    schemaVersion: 2,
    outcome: "ended",
    facts,
    endedSentences: [REMOVE],
    remains,
    asksNothing: [`# ${title}`],
  });
  const surveyed = async (...sentences: string[]) => {
    await scene.commit(DAY(1), "feat: add a switch", {
      "hook.ts": "export const legacyMode = 1;\n",
    });
    await scene.state(OLDER, ruleText("Remove the switch", ...sentences), DAY(2, 1));
    await scene.cycle({ survey: () => survey([], [ending()]) }, DAY(3));
    scene.asked.length = 0;
  };

  it("retires it once the project shows it is done, and cites what showed it", async () => {
    await surveyed(REMOVE);
    await scene.commit(DAY(4), "refactor: remove legacyMode", { "hook.ts": "export {};\n" });
    const answer = (request: unknown) => {
      const { facts } = request as { facts: Record<string, unknown>[] };
      expect(facts).toMatchObject([
        { kind: "date", today: "2026-06-05", statedOn: "2026-06-02" },
        { kind: "commit", on: "2026-06-04", subject: "refactor: remove legacyMode" },
        { kind: "files", filesBefore: 1, filesNow: 0, examplesNow: [] },
      ]);
      return ended([String(facts[2]!.id)]);
    };
    expect(await scene.cycle({ ending: answer }, DAY(5))).toMatchObject({ calls: 1, changed: 1 });
    expect(await scene.profile(OLDER)).toMatchObject({ state: "retired" });
    expect(await scene.cycle({}, DAY(9))).toEqual({ status: "idle" });
  });

  it("ends only the sentence that is over", async () => {
    await surveyed(REMOVE, KEEP);
    await scene.commit(DAY(4), "refactor: remove legacyMode", { "hook.ts": "export {};\n" });
    await scene.cycle({ ending: () => ended(["fact_2"], [KEEP]) }, DAY(5));
    expect(await scene.profile(OLDER)).toMatchObject({
      state: "active",
      endedParts: [{ sentences: [REMOVE] }],
    });
  });

  it("leaves in force the sentences that the answer says nothing of", async () => {
    await surveyed(REMOVE, KEEP, WIDTH, COLOR);
    await scene.commit(DAY(4), "refactor: remove legacyMode", { "hook.ts": "export {};\n" });
    await scene.cycle({ ending: () => ended(["fact_2"]) }, DAY(5));
    const profile = await scene.profile(OLDER);
    expect(profile).toMatchObject({ state: "active" });
    expect(profile.endedParts!.map(({ sentences }) => sentences)).toEqual([[REMOVE]]);
  });

  it("keeps what a finished rule replaced replaced, until the owner takes the rule back", async () => {
    const OLD_MODE = "Start every hook with legacyMode on.";
    await scene.commit(DAY(1), "feat: add a switch", {
      "hook.ts": "export const legacyMode = 1;\n",
    });
    await scene.state(OTHER, ruleText("Hooks", OLD_MODE, WIDTH), DAY(1, 1));
    await scene.state(OLDER, ruleText("Remove the switch", REMOVE), DAY(2, 1));
    await scene.cycle({ survey: () => survey([[OLDER, OTHER]], [ending()]) }, DAY(3));
    const replaces = {
      ...pair("contradict", [WIDTH]),
      citations: [
        { rule: "older", sentence: OLD_MODE },
        { rule: "newer", sentence: REMOVE },
      ],
    };
    const stands = () => ({ ...ended([]), outcome: "not_ended", endedSentences: [] });
    await scene.cycle({ pair: () => replaces, ending: stands }, DAY(3, 1));
    const now = () =>
      scene.store(async (storage) => {
        const ledger = readKnowledgeStore(storage);
        const rule = async (ruleId: string) => ({
          ruleId,
          text: new TextDecoder().decode(
            await readKnowledgeContent(storage, ledger.items.get(ruleId)!.contentHash),
          ),
          profile: await readKnowledgeRuleProfile(storage, ledger, ruleId),
        });
        return {
          hooks: await knowledgeRuleRelationsNow(storage, ledger, await rule(OTHER)),
          removal: await knowledgeRuleRelationsNow(storage, ledger, await rule(OLDER)),
        };
      });
    const replaced = [{ by: OLDER, sentences: [OLD_MODE] }];
    expect((await now()).hooks.profile).toMatchObject({ replacedParts: replaced });

    await scene.commit(DAY(4), "refactor: remove legacyMode", { "hook.ts": "export {};\n" });
    const again = () => survey([], [ending()]);
    await scene.cycle({ survey: again, ending: () => ended(["fact_2"]) }, DAY(5));
    expect(await scene.profile(OLDER)).toMatchObject({
      state: "retired",
      retiredBecause: "ended",
    });
    const finished = await now();
    expect(finished.hooks.profile).toMatchObject({ replacedParts: replaced });
    expect(finished.removal).toMatchObject({ partlyReplaces: [OTHER] });

    // The owner takes the rule back: its replacement was the owner's word only through it.
    await scene.store(async (storage) => {
      const by = { kind: "state", by: "owner", evidenceRefs: [] } as const;
      for (const change of [
        { ...by, toState: "active", reason: "restored" },
        { ...by, toState: "retired", reason: "owner_said" },
      ] as const)
        await changeKnowledgeRule(storage, { ruleId: OLDER, request: change });
    });
    const takenBack = await now();
    expect(takenBack.hooks.profile).not.toHaveProperty("replacedParts");
    expect(takenBack.removal).not.toHaveProperty("partlyReplaces");
  });

  const gone = (day: number, hour = 0) =>
    scene.commit(DAY(day, hour), `refactor: remove legacyMode ${day}`, {
      "hook.ts": "export {};\n",
    });
  const outcome = async () =>
    (await readKnowledgeRuleReviewState(scene.root)).endings[0]!.checked?.outcome;

  it("asks nothing more about a sentence that ended, whatever the project shows next", async () => {
    await surveyed(REMOVE, KEEP);
    await gone(4);
    await scene.cycle({ ending: () => ended(["fact_2"], [KEEP]) }, DAY(5));
    await scene.commit(DAY(5, 1), "docs: say that legacyMode is gone", { "note.md": "gone\n" });
    // The rules read differently now, so the survey is due again; it names the sentence once more.
    const again = { survey: () => survey([], [ending()]) };
    expect(await scene.cycle(again, DAY(6))).toMatchObject({ calls: 1, changed: 0 });
    expect(await outcome()).toBe("already_over");
  });

  it("judges a replaced sentence only once it holds again", async () => {
    await surveyed(REMOVE, KEEP);
    await scene.state(NEWER, ruleText("Keep the switch", SPACES), DAY(3, 1));
    const replaced = {
      ...pair("contradict", [KEEP]),
      citations: [
        { rule: "older", sentence: REMOVE },
        { rule: "newer", sentence: SPACES },
      ],
    };
    const both = () => survey([[NEWER, OLDER]], [ending()]);
    const stands = () => ({ ...ended([]), outcome: "not_ended", endedSentences: [] });
    await scene.cycle({ survey: both, ending: stands }, DAY(4, 1));
    await scene.cycle({ pair: () => replaced }, DAY(4, 2));
    await gone(4, 3);
    await scene.cycle({ survey: both }, DAY(6));
    expect(await outcome()).toBe("already_over");
    await scene.store((storage) =>
      changeKnowledgeRule(storage, {
        ruleId: NEWER,
        request: {
          kind: "state",
          toState: "retired",
          reason: "owner_said",
          by: "owner",
          evidenceRefs: [],
        },
      }),
    );
    await scene.cycle({ survey: both, ending: () => ended(["fact_2"], [KEEP]) }, DAY(8));
    expect((await scene.profile(OLDER))!.endedParts).toMatchObject([{ sentences: [REMOVE] }]);
  });

  it("goes on asking about the rest of a quote, and stores the same part once", async () => {
    const both = `${REMOVE} ${KEEP}`;
    await scene.commit(DAY(1), "feat: add a switch", {
      "hook.ts": "export const legacyMode = 1;\n",
    });
    await scene.state(OLDER, ruleText("Remove the switch", both), DAY(2));
    await scene.cycle({ survey: () => survey([], [ending(both)]) }, DAY(3));
    await gone(4);
    const partly = () => ended(["fact_2"], [KEEP]);
    expect(await scene.cycle({ ending: partly }, DAY(5))).toMatchObject({ changed: 1 });
    await scene.commit(DAY(5, 1), "docs: say that legacyMode is gone", { "note.md": "gone\n" });
    const again = { ending: partly, survey: () => survey([], [ending(both)]) };
    expect(await scene.cycle(again, DAY(6))).toMatchObject({ calls: 2, changed: 0 });
    expect(await outcome()).toBe("already_over");
  });

  it("asks again only when the project shows something new, and looks once a day", async () => {
    await surveyed(REMOVE);
    const stands = () => ({ ...ended([]), outcome: "not_ended", endedSentences: [] });
    await scene.cycle({ ending: stands }, DAY(5));
    expect(await scene.cycle({}, DAY(5, 12))).toEqual({ status: "idle" });
    expect(await scene.cycle({}, DAY(6))).toMatchObject({ calls: 0, changed: 0 });
    expect((await readKnowledgeRuleReviewState(scene.root)).endings[0]!.checked).toMatchObject({
      outcome: "not_ended",
    });
    await scene.commit(DAY(6, 1), "refactor: remove legacyMode", { "hook.ts": "export {};\n" });
    expect(await scene.cycle({ ending: () => ended(["fact_2"]) }, DAY(7))).toMatchObject({
      calls: 1,
      changed: 1,
    });
  });

  it("goes on from the commits it read on the day before", async () => {
    await surveyed(REMOVE);
    const stands = () => ({ ...ended([]), outcome: "not_ended", endedSentences: [] });
    await scene.cycle({ ending: stands }, DAY(5));
    // Counts only the record holds show that the commits before were not read again.
    let read = 0;
    await updateKnowledgeRuleReviewState(scene.root, (state) => {
      const { relevance } = state.endings[0]!.commitsLooked!;
      read = relevance.texts;
      relevance.texts += 1_000;
      return state;
    });
    await scene.commit(DAY(5, 1), "docs: paint a button", { "note.md": "red\n" });
    expect(await scene.cycle({}, DAY(6))).toMatchObject({ calls: 0 });
    const [ending] = (await readKnowledgeRuleReviewState(scene.root)).endings;
    expect(ending!.commitsLooked!.relevance.texts).toBe(read + 1_001);
  });

  it("asks nothing without evidence, until the day the rule names has passed", async () => {
    await scene.state(OLDER, ruleText("Trial", REMOVE), DAY(2));
    await scene.cycle(
      { survey: () => survey([], [ending(REMOVE, "2026-06-10", ["neverWritten"])]) },
      DAY(3),
    );
    expect(await scene.cycle({}, DAY(3, 1))).toMatchObject({ calls: 0 });
    expect(await scene.cycle({}, DAY(10))).toMatchObject({ calls: 0 });
    expect(
      await scene.cycle({ ending: () => ended(["fact_1"], [], "Trial") }, DAY(11)),
    ).toMatchObject({
      changed: 1,
    });
  });
});

describe("what stops the review", () => {
  const trial = {
    rule: OLDER,
    quote: TABS,
    endsWhen: "The trial is over.",
    endsOn: "2026-06-04",
    probes: ["neverWritten"],
  };

  it("leaves a store this version may not write alone", async () => {
    await twoRules();
    const store = <T extends object>(own: T) =>
      reading(own, "writableEventSchemaVersion" as keyof T, () => 19);
    expect(await scene.cycle({}, DAY(3), { store })).toEqual({ status: "unavailable" });
    expect(await scene.cycle({ survey: () => survey() }, DAY(3))).toMatchObject({ calls: 1 });
  });

  it("fails when the closed work cannot be read, rather than judging without it", async () => {
    await scene.state(OLDER, ruleText("Tabs", TABS), DAY(1));
    await scene.cycle({ survey: () => survey([], [trial]) }, DAY(2));
    const project = <T extends object>(own: T) =>
      reading(own, "writableEventSchemaVersion" as keyof T, () => {
        throw new Error("The work records cannot be read.");
      });
    await expect(scene.cycle({}, DAY(5), { project })).rejects.toThrow("cannot be read");
  });

  it("names the survey, or the rule whose ending was asked, that has no answer", async () => {
    await scene.state(OLDER, ruleText("Tabs", TABS), DAY(1));
    await expect(scene.cycle({ survey: () => UNANSWERED }, DAY(2))).rejects.toThrow(
      "survey has no answer",
    );
    await scene.cycle({ survey: () => survey([], [trial]) }, DAY(3));
    await expect(scene.cycle({ ending: () => UNANSWERED }, DAY(5))).rejects.toThrow(
      `no answer on an ending of ${OLDER}`,
    );
  });
});

describe("the review's record", () => {
  it("starts over when a list of it is damaged", async () => {
    await named();
    const kept = resolve(scene.root, ".lervo/state/knowledge/rule-review.json");
    await writeFile(kept, JSON.stringify({ schemaVersion: 1, overlaps: {}, endings: [] }));
    expect(await readKnowledgeRuleReviewState(scene.root)).toEqual({
      survey: null,
      overlaps: [],
      endings: [],
    });
  });

  it("surveys a rule set once, and a changed one a day later at the earliest", async () => {
    await twoRules();
    await scene.cycle({ survey: () => survey() }, DAY(3));
    expect(await scene.cycle({}, DAY(9))).toEqual({ status: "idle" });
    await scene.state(OTHER, ruleText("Color", COLOR), DAY(9));
    await scene.cycle({ survey: () => survey() }, DAY(9, 1));
    await scene.state(OTHER, ruleText("Color", `${COLOR} Always.`), DAY(9, 2));
    expect(await scene.cycle({}, DAY(9, 3))).toEqual({ status: "idle" });
    expect(await scene.cycle({ survey: () => survey() }, DAY(10, 1))).toMatchObject({ calls: 1 });
  });

  it("records nothing for a call that could not run, and stops there", async () => {
    await named();
    const before = await readKnowledgeRuleReviewState(scene.root);
    expect(await scene.cycle({ pair: () => DEFERRED }, DAY(3, 1))).toEqual({
      status: "completed",
      calls: 0,
      changed: 0,
      waiting: 1,
      version: null,
    });
    expect(await readKnowledgeRuleReviewState(scene.root)).toEqual(before);
  });

  it("reports a failed check, still asks the others, and tries it again later each time", async () => {
    await scene.state(OTHER, ruleText("Color", COLOR), DAY(1));
    await twoRules(ruleText("Tabs", TABS));
    await scene.cycle(
      {
        survey: () =>
          survey([
            [OTHER, NEWER],
            [NEWER, OLDER],
          ]),
      },
      DAY(3),
    );
    const failing = (request: unknown) =>
      JSON.stringify(request).includes(COLOR) ? UNANSWERED : pair("contradict");
    await expect(scene.cycle({ pair: failing }, DAY(4))).rejects.toThrow(OTHER);
    expect(await scene.profile(OLDER)).toMatchObject({ state: "superseded" });
    const surveyed = { survey: () => survey(), pair: failing };
    await scene.cycle(surveyed, DAY(4, 5));
    await expect(scene.cycle(surveyed, DAY(4, 6))).rejects.toThrow(OTHER);
    expect((await readKnowledgeRuleReviewState(scene.root)).overlaps).toMatchObject([
      { checked: { outcome: "failed", failures: 2 } },
    ]);
    const asked = scene.asked.length;
    await scene.cycle({}, DAY(4, 17));
    expect(scene.asked).toHaveLength(asked);
    await expect(scene.cycle(surveyed, DAY(4, 18))).rejects.toThrow(OTHER);
  });

  it("names every question that failed", async () => {
    await scene.state(OTHER, ruleText("Color", COLOR), DAY(1));
    await twoRules(ruleText("Tabs", TABS));
    const pairs: [string, string][] = [
      [OTHER, NEWER],
      [NEWER, OLDER],
    ];
    await scene.cycle({ survey: () => survey(pairs) }, DAY(3));
    const failure = await scene.cycle({ pair: () => UNANSWERED }, DAY(4)).catch((error) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).message).toContain(OTHER);
    expect((failure as AggregateError).message).toContain(OLDER);
  });

  it("starts no question past the cycle's calls and leaves them for the next", async () => {
    const letters = ["1", "2", "3", "4", "5", "6"];
    for (const [at, letter] of letters.entries())
      await scene.state(
        ruleId(letter),
        ruleText(`Rule ${letter}`, `${TABS} ${letter}`),
        DAY(1, at),
      );
    await scene.cycle(
      {
        survey: () => survey(letters.slice(1).map((letter) => [ruleId("1"), ruleId(letter)])),
      },
      DAY(3),
    );
    expect(await scene.cycle({ pair: () => pair("unrelated") }, DAY(3, 1))).toMatchObject({
      calls: 4,
      waiting: 1,
    });
    expect(await scene.cycle({ pair: () => pair("unrelated") }, DAY(3, 2))).toMatchObject({
      calls: 1,
      waiting: 0,
    });
  });

  it("does nothing in a store without rules", async () => {
    expect(await scene.cycle({}, DAY(3))).toEqual({ status: "idle" });
  });
});
