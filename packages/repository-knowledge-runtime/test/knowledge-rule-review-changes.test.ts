// What the rule review does when the rules change under it (rule lifecycle, "The rule review"): a
// decision is stored only on the words its check read, never on a rule the owner took back, and it
// is planned again when another write changed the rule's profile first.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { generatedRulePath, sha256 } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { storeInstructionPlanning } from "../src/instruction-store-planning.js";
import { changeKnowledgeRule } from "../src/knowledge-rule-changes.js";
import { knowledgeRulePartsNow } from "../src/knowledge-rule-holds-now.js";
import { readKnowledgeRuleReviewState } from "../src/knowledge-rule-review-state.js";
import {
  writeKnowledgeRuleEnding,
  writeKnowledgeRuleOverlap,
} from "../src/knowledge-rule-review-write.js";
import { readKnowledgeStore } from "../src/knowledge-store.js";
import {
  reading,
  reviewScene,
  ruleId,
  ruleText,
  UNANSWERED,
  type ReviewScene,
} from "./knowledge-rule-review-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
let scene: ReviewScene;
beforeEach(async () => {
  const home = await mkdtemp(resolve(tmpdir(), "lervo-rule-review-changes-"));
  roots.push(home);
  process.env.LERVO_USER_STATE_DIRECTORY = home;
  scene = await reviewScene(roots, home);
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const [FIRST, SECOND, THIRD] = [ruleId("c"), ruleId("b"), ruleId("d")];
const TABS = "Indent every file with tabs.";
const WIDTH = "Keep each line under one hundred characters.";
const SPACES = "Indent every file with spaces.";
const ANY_WIDTH = "Let a line be as long as it needs to be.";
const EITHER = "Indent each file the way it already is.";
const DAY = (day: number, hour = 0) => new Date(Date.UTC(2026, 5, day, hour)).toISOString();

const survey = (overlaps: [string, string][], endings: Record<string, unknown>[] = []) => ({
  schemaVersion: 1,
  overlaps: overlaps.map(([first, second]) => ({ first, second, relation: "contradicts" })),
  endings,
});
const reversed = (older: string, newer: string, olderRemains: string[] = []) => ({
  schemaVersion: 2,
  sharedScope: true,
  relation: "contradict",
  citations: [
    { rule: "older", sentence: older },
    { rule: "newer", sentence: newer },
  ],
  olderRemains,
});
const unrelated = { ...reversed(TABS, EITHER), relation: "unrelated", citations: [] };

const change = (
  storage: KnowledgeStoreStorage,
  rule: string,
  toState: "retired" | "active",
  reason: "restored" | "owner_said" | "ended" = toState === "active" ? "restored" : "owner_said",
) =>
  changeKnowledgeRule(storage, {
    ruleId: rule,
    request: {
      kind: "state",
      toState,
      reason,
      by: "owner",
      evidenceRefs: [],
    },
  });
const takeBack = (rule: string) =>
  scene.store(async (storage) => {
    await change(storage, rule, "retired");
    await change(storage, rule, "active");
  });

describe("an ending decided while its rule changes", () => {
  const ending = {
    rule: FIRST,
    quote: TABS,
    endsWhen: "The trial is over.",
    endsOn: "2026-06-04",
    probes: ["neverWritten"],
  };
  const ended = {
    schemaVersion: 2,
    outcome: "ended",
    facts: ["fact_1"],
    endedSentences: [TABS],
    remains: [],
    asksNothing: ["# Tabs"],
  };
  const surveyed = async () => {
    await scene.state(FIRST, ruleText("Tabs", TABS), DAY(1));
    await scene.cycle({ survey: () => survey([], [ending]) }, DAY(2));
  };
  const outcomes = async () =>
    (await readKnowledgeRuleReviewState(scene.root)).endings.map(({ checked }) => checked?.outcome);

  it("stores nothing on words the owner restated, and drops the question about the old ones", async () => {
    await surveyed();
    const restated = async () => {
      await scene.state(FIRST, ruleText("Tabs", TABS, WIDTH), DAY(5));
      return ended;
    };
    expect(await scene.cycle({ ending: restated }, DAY(5))).toMatchObject({ calls: 1, changed: 0 });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
    expect(await outcomes()).toEqual(["not_applied"]);
    await scene.cycle({ survey: () => survey([]) }, DAY(6));
    expect(await outcomes()).toEqual([]);
  });

  it("leaves a rule the owner took back during the check", async () => {
    await surveyed();
    const restored = async () => {
      await takeBack(FIRST);
      return ended;
    };
    expect(await scene.cycle({ ending: restored }, DAY(5))).toMatchObject({ calls: 1, changed: 0 });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
    expect(await outcomes()).toEqual(["not_applied"]);
  });

  it("marks no part of a rule the owner retired during the check", async () => {
    await scene.state(FIRST, ruleText("Tabs", TABS, WIDTH), DAY(1));
    await scene.cycle({ survey: () => survey([], [ending]) }, DAY(2));
    const retired = async () => {
      await scene.store((storage) => change(storage, FIRST, "retired"));
      return { ...ended, remains: [WIDTH] };
    };
    expect(await scene.cycle({ ending: retired }, DAY(5))).toMatchObject({ calls: 1, changed: 0 });
    expect((await scene.profile(FIRST)).endedParts).toBeUndefined();
    expect(await outcomes()).toEqual(["not_applied"]);
  });

  it("asks nothing about a rule the owner took back before it", async () => {
    await surveyed();
    await takeBack(FIRST);
    expect(await scene.cycle({}, DAY(5))).toMatchObject({ calls: 0, changed: 0 });
    expect(await outcomes()).toEqual(["taken_back"]);
  });

  it("asks nothing about a rule whose statement time an import hides", async () => {
    await scene.imported(
      { [FIRST]: ruleText("Tabs", TABS), [SECOND]: ruleText("Width", WIDTH) },
      DAY(1),
    );
    await scene.cycle({ survey: () => survey([], [ending]) }, DAY(2));
    expect(await scene.cycle({}, DAY(5))).toMatchObject({ calls: 0, changed: 0 });
    expect(await outcomes()).toEqual(["statement_time_unknown"]);
  });

  it("changes nothing of a rule without a title, which has no lifecycle", async () => {
    await scene.state(FIRST, `${TABS}\n`, DAY(1));
    await scene.cycle({ survey: () => survey([], [ending]) }, DAY(2));
    const untitled = () => ({ ...ended, asksNothing: [] });
    expect(await scene.cycle({ ending: untitled }, DAY(5))).toMatchObject({
      calls: 1,
      changed: 0,
    });
    expect(await outcomes()).toEqual(["not_applied"]);
  });

  it("is not asked once an earlier answer of the cycle was stored on a restated rule set", async () => {
    await surveyed();
    await scene.state(SECOND, ruleText("Spaces", SPACES), DAY(2, 1));
    await scene.state(THIRD, ruleText("As it is", EITHER), DAY(2, 2));
    await scene.cycle({ survey: () => survey([[THIRD, SECOND]], [ending]) }, DAY(3, 3));
    const restated = async () => {
      await scene.state(FIRST, ruleText("Tabs", TABS, WIDTH), DAY(5));
      return reversed(SPACES, EITHER);
    };
    expect(await scene.cycle({ pair: restated }, DAY(5))).toMatchObject({ calls: 1, changed: 1 });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
  });
});

describe("two rules, one of which the owner takes back during the check", () => {
  it("stores nothing", async () => {
    await scene.state(FIRST, ruleText("Tabs", TABS), DAY(1));
    await scene.state(SECOND, ruleText("Spaces", SPACES), DAY(2));
    await scene.cycle({ survey: () => survey([[SECOND, FIRST]]) }, DAY(3));
    const restored = async () => {
      await takeBack(FIRST);
      return reversed(TABS, SPACES);
    };
    expect(await scene.cycle({ pair: restored }, DAY(4))).toMatchObject({ calls: 1, changed: 0 });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
    expect((await readKnowledgeRuleReviewState(scene.root)).overlaps).toMatchObject([
      { checked: { outcome: "not_applied" } },
    ]);
  });
});

describe("a rule that had replaced part of another", () => {
  /** SECOND replaced FIRST's tabs, and a survey named SECOND beside the later THIRD. */
  const chained = async () => {
    await scene.state(FIRST, ruleText("Tabs", TABS, WIDTH), DAY(1));
    await scene.state(SECOND, ruleText("Spaces", SPACES), DAY(2));
    await scene.cycle({ survey: () => survey([[SECOND, FIRST]]) }, DAY(3));
    await scene.cycle({ pair: () => reversed(TABS, SPACES, [WIDTH]) }, DAY(3, 1));
    await scene.state(THIRD, ruleText("As it is", EITHER), DAY(4));
    await scene.cycle({ survey: () => survey([[THIRD, SECOND]]) }, DAY(5));
    scene.asked.length = 0;
  };
  const aboutFirst = (request: unknown) =>
    (request as { olderRule: { text: string } }).olderRule.text.includes(WIDTH);

  /** What is told under FIRST: a mark an ended rule left stays recorded, for when it is restored. */
  const toldOfFirst = () =>
    scene.store(async (storage) =>
      (await storeInstructionPlanning(storage))!.partsNote(generatedRulePath(FIRST)),
    );

  it("hands its part on when the later rule reverses that too", async () => {
    await chained();
    const pair = (request: unknown) =>
      aboutFirst(request) ? reversed(TABS, EITHER, [WIDTH]) : reversed(SPACES, EITHER);
    expect(await scene.cycle({ pair }, DAY(5, 1))).toMatchObject({ calls: 2, changed: 1 });
    expect(await scene.profile(SECOND)).toMatchObject({ state: "superseded", supersededBy: THIRD });
    const told = await toldOfFirst();
    expect(told).toContain(THIRD);
    expect(told).toContain(TABS);
    expect(told).not.toContain(SECOND);
  });

  it("lets the part hold again when the later rule leaves it alone", async () => {
    await chained();
    const pair = (request: unknown) => (aboutFirst(request) ? unrelated : reversed(SPACES, EITHER));
    expect(await scene.cycle({ pair }, DAY(5, 1))).toMatchObject({ calls: 2, changed: 1 });
    expect(await scene.profile(SECOND)).toMatchObject({ state: "superseded" });
    expect(await toldOfFirst()).toBe("");
  });

  it("stays marked by a finished rule when a later rule reverses another sentence", async () => {
    await scene.state(FIRST, ruleText("Tabs", TABS, WIDTH, EITHER), DAY(1));
    await scene.state(SECOND, ruleText("Spaces", SPACES), DAY(2));
    await scene.cycle({ survey: () => survey([[SECOND, FIRST]]) }, DAY(3));
    await scene.cycle({ pair: () => reversed(TABS, SPACES, [WIDTH, EITHER]) }, DAY(3, 1));
    await scene.store((storage) => change(storage, SECOND, "retired", "ended"));
    await scene.state(THIRD, ruleText("Any width", ANY_WIDTH), DAY(4));
    await scene.cycle({ survey: () => survey([[THIRD, FIRST]]) }, DAY(5));
    await scene.cycle({ pair: () => reversed(WIDTH, ANY_WIDTH, [EITHER]) }, DAY(5, 1));
    expect((await scene.profile(FIRST)).replacedParts).toMatchObject([
      { by: SECOND, sentences: [TABS] },
      { by: THIRD, sentences: [WIDTH] },
    ]);
  });

  it("marks nothing on the older one the owner took back during the check", async () => {
    await chained();
    const pair = async (request: unknown) => {
      if (!aboutFirst(request)) return reversed(SPACES, EITHER);
      await takeBack(FIRST);
      return reversed(TABS, EITHER, [WIDTH]);
    };
    expect(await scene.cycle({ pair }, DAY(5, 1))).toMatchObject({ calls: 2, changed: 1 });
    expect(await scene.profile(SECOND)).toMatchObject({ state: "superseded" });
    expect(await toldOfFirst()).toBe("");
  });

  it("keeps the part marked, and says once who is unread, when the later rule cannot be read", async () => {
    await chained();
    const { text, parts } = await scene.store(async (storage) => {
      const ledger = readKnowledgeStore(storage);
      const text = ruleText("Tabs", TABS, WIDTH);
      const profile = await scene.profile(FIRST);
      const [part] = profile.replacedParts!;
      const again = { ...profile, replacedParts: [part!, { ...part!, sentences: [WIDTH] }] };
      const artifacts = reading(storage.artifacts, "get", () => () => {
        throw new Error("The object cannot be read.");
      });
      const unread = reading(storage, "artifacts", () => artifacts);
      return { text, parts: await knowledgeRulePartsNow(unread, ledger, again, text) };
    });
    expect(text).toContain(TABS);
    expect(parts.replacedParts.flatMap(({ sentences }) => sentences)).toEqual([TABS, WIDTH]);
    expect(parts.unreadable).toEqual([SECOND]);
  });

  it("stores nothing while one of the two has no answer", async () => {
    await chained();
    const pair = (request: unknown) =>
      aboutFirst(request) ? UNANSWERED : reversed(SPACES, EITHER);
    await expect(scene.cycle({ pair }, DAY(5, 1))).rejects.toThrow(FIRST);
    expect(await scene.profile(SECOND)).toMatchObject({ state: "active" });
    expect(await scene.profile(FIRST)).toMatchObject({ replacedParts: [{ by: SECOND }] });
  });
});

describe("a decision the store refuses", () => {
  it("fails at once, with the store's reason", async () => {
    const [older, newer] = [ruleText("Tabs", TABS), ruleText("Spaces", SPACES)];
    const hash = (text: string) => sha256(new TextEncoder().encode(text));
    await scene.state(FIRST, older, DAY(1));
    await scene.state(SECOND, newer, DAY(2));
    const supersede = {
      ruleId: FIRST,
      olderContentHash: hash(older),
      reason: "newer_statement" as const,
      evidenceRefs: [hash(older)],
    };
    const written = scene.store((storage) =>
      writeKnowledgeRuleOverlap(storage, {
        root: scene.root,
        newer: { ruleId: SECOND, contentHash: hash(newer) },
        olderRuleId: FIRST,
        supersedes: [supersede, supersede],
        replacedParts: [],
        now: new Date(DAY(5)),
      }),
    );
    await expect(written).rejects.toMatchObject({ code: "knowledge_content_invalid" });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
  });
});

describe("a decision another write gets ahead of", () => {
  const text = ruleText("Tabs", TABS);
  const contentHash = sha256(new TextEncoder().encode(text));
  /** Retires FIRST while its weight changes under the first `races` plans; counts the plans. */
  const raced = (races: number) =>
    scene.store(async (storage) => {
      let plans = 0;
      const artifacts = new Proxy(storage.artifacts, {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name);
          if (typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            const read = (await Reflect.apply(value, target, args)) as unknown;
            if (read instanceof Uint8Array && sha256(read) === contentHash) {
              plans += 1;
              if (plans <= races)
                await changeKnowledgeRule(storage, {
                  ruleId: FIRST,
                  request: {
                    kind: "weight",
                    toWeight: plans % 2 === 1 ? "required" : "normal",
                    reason: "stated",
                    by: "owner",
                    evidenceRefs: [],
                  },
                });
            }
            return read;
          };
        },
      });
      const written = await writeKnowledgeRuleEnding(
        reading(storage, "artifacts", () => artifacts),
        {
          root: scene.root,
          ruleId: FIRST,
          contentHash,
          decision: {
            kind: "state",
            toState: "retired",
            reason: "ended",
            by: "lervo",
            evidenceRefs: [contentHash],
          },
          now: new Date(DAY(5)),
        },
      ).catch((error: unknown) => error);
      return { written, plans };
    });
  beforeEach(() => scene.state(FIRST, text, DAY(1)));

  it("is planned again on the new profile and keeps what the other write stored", async () => {
    expect(await raced(1)).toMatchObject({ written: { outcome: "stored" } });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "retired", weight: "required" });
  });

  it("is reported, not stored, when every attempt is raced", async () => {
    expect(await raced(3)).toMatchObject({ written: { code: "knowledge_write_raced" }, plans: 3 });
    expect(await scene.profile(FIRST)).toMatchObject({ state: "active" });
  });
});
