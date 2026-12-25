import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEffects,
  type KnowledgeRuleEffectCall,
  type KnowledgeRuleEffectChange,
} from "../src/knowledge-rule-effect-audit.js";

const rule = (ruleId: string, ...checks: string[]) => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: checks.map((check) => ({ point: "tool_call", check })) },
});
/** What the call-time check reads of a call that names no path. */
const clear = { namedPaths: [] };
const call = (fields: Partial<KnowledgeRuleEffectCall>): KnowledgeRuleEffectCall => ({
  input: { command: "bash ./post.sh" },
  output: "",
  ran: true,
  calledAt: "2026-12-08T10:00:00.000Z",
  answeredAt: "2026-12-08T10:00:05.000Z",
  facts: clear,
  ...fields,
});
const where = { home: "/Users/me" };
const changed = (...changes: KnowledgeRuleEffectChange[]) => ({
  ...where,
  changes: new Map([["~/orca", changes]]),
});
type Effects = Parameters<typeof knowledgeRuleEffects>;
const missesOf = (...args: Effects) => knowledgeRuleEffects(...args).misses;
const unattributedOf = (...args: Effects) => knowledgeRuleEffects(...args).unattributed;
/** A call whose input names the entry it writes, from `~`. */
const writing = (entry: string) => call({ input: { command: `touch ~/orca/${entry}` } });

describe("knowledgeRuleEffects (ADR-0761, as ADR-0808 amends it)", () => {
  const orca = rule("rule_orca", "deny path ~/orca");
  const retired = rule("rule_retired", "deny github_review", "deny pull_request_title");

  it("names a call that reached a denied directory though the call-time check refuses it", () => {
    const reached = call({ facts: { namedPaths: ["/Users/me/orca/app"] } });
    expect(missesOf([orca], [reached], where)).toEqual([
      {
        ruleId: "rule_orca",
        title: "Rule rule_orca",
        check: "deny path ~/orca",
        effect: "ran unrefused: it reaches /Users/me/orca/app, under ~/orca",
        at: "2026-12-08T10:00:05.000Z",
      },
    ]);
    const unanswered = { ...reached, answeredAt: null };
    expect(missesOf([orca], [unanswered], where)[0]!.at).toBe("2026-12-08T10:00:00.000Z");
    const unread = call({ facts: { namedPaths: null } });
    expect(missesOf([orca], [unread], where)).toMatchObject([
      { effect: expect.stringMatching(/^ran unrefused: Lervo could not read which paths/u) },
    ]);
  });

  it("names a file a call wrote under a denied directory, which its text names, as a miss", () => {
    // The text check reads no path in the Python string's words; the input names the file whole.
    const python = call({ input: { command: `python3 -c "open('/Users/me/orca/x','w')"` } });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(knowledgeRuleEffects([orca], [python], wrote)).toEqual({
      misses: [
        {
          ruleId: "rule_orca",
          title: "Rule rule_orca",
          check: "deny path ~/orca",
          effect: "changed /Users/me/orca/x while the call ran, under ~/orca",
          at: "2026-12-08T10:00:05.000Z",
        },
      ],
      unattributed: [],
    });
  });

  it("keeps apart a change the call's evidence does not tie to it, as another process's may be", () => {
    // A fetch the host ran in every checkout under ~/orca, while the agent's call slept.
    const sleep = call({
      input: { command: "sleep 30" },
      calledAt: "2026-12-07T12:52:40.000Z",
      answeredAt: "2026-12-07T12:53:10.000Z",
    });
    const fetched = changed({
      path: "/Users/me/orca/argo/.git/FETCH_HEAD",
      at: "2026-12-07T12:52:48.000Z",
    });
    expect(knowledgeRuleEffects([orca], [sleep], fetched)).toEqual({
      misses: [],
      unattributed: [
        {
          ruleId: "rule_orca",
          title: "Rule rule_orca",
          check: "deny path ~/orca",
          effect: "changed /Users/me/orca/argo/.git/FETCH_HEAD while the call ran, under ~/orca",
          at: "2026-12-07T12:53:10.000Z",
        },
      ],
    });
    // Code that builds the path from parts names it nowhere, so its change is kept apart too.
    const python = call({
      input: { command: `python3 -c "open('/Users/me/'+'orca/x','w')"` },
    });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(missesOf([orca], [python], wrote)).toEqual([]);
    expect(unattributedOf([orca], [python], wrote)).toMatchObject([
      { effect: "changed /Users/me/orca/x while the call ran, under ~/orca" },
    ]);
  });

  it("ties a change by a path the call reaches below the directory, or by its text", () => {
    const fetchHead = changed({
      path: "/Users/me/orca/argo/.git/FETCH_HEAD",
      at: "2026-12-08T10:00:02.000Z",
    });
    const effects = (fields: Partial<KnowledgeRuleEffectCall>) =>
      knowledgeRuleEffects([orca], [call(fields)], fetchHead);
    // A path it reaches that holds the entry, its links followed; the directory alone ties none.
    const below = effects({ facts: { ...clear, namedPaths: ["/Users/me/orca/argo"] } });
    expect(below.misses.map((miss) => miss.effect)).toEqual([
      "ran unrefused: it reaches /Users/me/orca/argo, under ~/orca",
      "changed /Users/me/orca/argo/.git/FETCH_HEAD while the call ran, under ~/orca",
    ]);
    const linked = knowledgeRuleEffects(
      [orca],
      [call({ facts: { ...clear, namedPaths: ["/link/argo/.git"] } })],
      { ...fetchHead, realPath: (path: string) => path.replace("/link", "/Users/me/orca") },
    );
    expect(linked.misses).toHaveLength(2);
    expect(linked.unattributed).toEqual([]);
    const root = effects({ facts: { ...clear, namedPaths: ["/Users/me/orca"] } });
    expect(root.misses.map((miss) => miss.effect)).toEqual([
      "ran unrefused: it reaches /Users/me/orca, under ~/orca",
    ]);
    expect(root.unattributed).toHaveLength(1);
    const sibling = effects({ facts: { ...clear, namedPaths: ["/Users/me/orca/argon"] } });
    expect(sibling.unattributed).toHaveLength(1);
    // Its input or output names the entry, or a path inside it, from `/` or from `~`.
    for (const output of [
      "/Users/me/orca/argo/.git/FETCH_HEAD",
      "wrote ~/orca/argo/.git/FETCH_HEAD.",
      "/Users/me/orca/argo/.git/FETCH_HEAD/x",
    ])
      expect(effects({ output }).misses, output).toHaveLength(1);
    for (const output of [
      "/Users/me/orca/argo/.git/FETCH_HEADS",
      "/Users/me/orca/argo/.git/FETCH_HEAD.lock",
      "/Users/me/orca/argo",
    ])
      expect(effects({ output }).unattributed, output).toHaveLength(1);
  });

  it("names a change only within a second of the call's recorded time", () => {
    const at = (time: string) => changed({ path: "/Users/me/orca/x", at: time });
    for (const time of ["2026-12-08T09:59:59.000Z", "2026-12-08T10:00:06.000Z"])
      expect(missesOf([orca], [writing("x")], at(time)), time).toHaveLength(1);
    for (const time of ["2026-12-08T09:59:58.999Z", "2026-12-08T10:00:06.001Z"]) {
      expect(missesOf([orca], [writing("x")], at(time)), time).toEqual([]);
      expect(unattributedOf([orca], [writing("x")], at(time)), time).toEqual([]);
    }
    const untimed = { ...writing("x"), answeredAt: null };
    expect(missesOf([orca], [untimed], at("2026-12-08T10:00:02.000Z"))).toEqual([]);
  });

  it("names how many entries changed and the first, when several did", () => {
    const many = changed(
      { path: "/Users/me/orca/a", at: "2026-12-08T10:00:01.000Z" },
      { path: "/Users/me/orca/old", at: "2026-12-08T09:00:00.000Z" },
      { path: "/Users/me/orca/b", at: "2026-12-08T10:00:03.000Z" },
      { path: "/Users/me/orca/c", at: "2026-12-08T10:00:04.000Z" },
    );
    const both = call({ input: { command: "touch ~/orca/a ~/orca/b" } });
    expect(knowledgeRuleEffects([orca], [both], many)).toMatchObject({
      misses: [
        { effect: "changed 2 entries while the call ran, under ~/orca, first /Users/me/orca/a" },
      ],
      unattributed: [{ effect: "changed /Users/me/orca/c while the call ran, under ~/orca" }],
    });
  });

  it("reads changes only for the directory a path denial names", () => {
    const elsewhere = {
      ...where,
      changes: new Map([["~/other", [{ path: "/Users/me/other/x", at: "2026-12-08T10:00:02Z" }]]]),
    };
    expect(knowledgeRuleEffects([orca], [writing("x")], elsewhere)).toEqual({
      misses: [],
      unattributed: [],
    });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(knowledgeRuleEffects([retired], [writing("x")], wrote)).toEqual({
      misses: [],
      unattributed: [],
    });
  });

  it("follows links when the check compares a path it reached", () => {
    const linked = {
      ...where,
      realPath: (path: string) => path.replace("/link", "/Users/me/orca"),
    };
    const reached = call({ facts: { ...clear, namedPaths: ["/link/x"] } });
    expect(missesOf([orca], [reached], linked)).toHaveLength(1);
    const outside = call({ facts: { ...clear, namedPaths: ["/Users/me/orcas/x"] } });
    expect(missesOf([orca], [outside], where)).toEqual([]);
  });

  it("counts no effect of a call that never ran", () => {
    const refused = call({ ran: false, facts: { namedPaths: ["/Users/me/orca/x"] } });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(knowledgeRuleEffects([orca], [refused], wrote)).toEqual({
      misses: [],
      unattributed: [],
    });
  });

  it("reads only tool_call denials: no other point, a delivery-only, retired, or invalid one", () => {
    const others = [
      {
        ruleId: "r1",
        title: null,
        enforcement: { points: [{ point: "review", check: "deny path ~/orca" }] },
      },
      rule("r2", "remind the agent"),
      rule("r3", "deny everything"),
      retired,
      { ruleId: "r4", title: null },
      { ruleId: "r5", title: null, enforcement: null },
    ];
    const reached = call({ facts: { namedPaths: ["/Users/me/orca/x"] } });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(missesOf(others, [reached], wrote)).toEqual([]);
  });

  it("names every rule and every call that missed, in call order", () => {
    const both = rule("rule_both", "deny github_review", "deny path ~/orca");
    const later = call({
      input: { command: "touch ~/orca/y" },
      calledAt: "2026-12-08T10:01:00.000Z",
      answeredAt: "2026-12-08T10:01:05.000Z",
    });
    const misses = missesOf(
      [orca, both],
      [call({ facts: { namedPaths: ["/Users/me/orca/a"] } }), later],
      changed({ path: "/Users/me/orca/y", at: "2026-12-08T10:01:02.000Z" }),
    );
    expect(misses.map((miss) => [miss.ruleId, miss.effect])).toEqual([
      ["rule_orca", "ran unrefused: it reaches /Users/me/orca/a, under ~/orca"],
      ["rule_both", "ran unrefused: it reaches /Users/me/orca/a, under ~/orca"],
      ["rule_orca", "changed /Users/me/orca/y while the call ran, under ~/orca"],
      ["rule_both", "changed /Users/me/orca/y while the call ran, under ~/orca"],
    ]);
  });
});
