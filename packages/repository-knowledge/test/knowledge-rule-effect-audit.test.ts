import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEffectMisses,
  type KnowledgeRuleEffectCall,
  postedForgeUrl,
} from "../src/knowledge-rule-effect-audit.js";

const rule = (ruleId: string, ...checks: string[]) => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: checks.map((check) => ({ point: "tool_call", check })) },
});
const call = (fields: Partial<KnowledgeRuleEffectCall>): KnowledgeRuleEffectCall => ({
  input: { command: "gh pr review 7 --approve" },
  output: "",
  ran: true,
  calledAt: "2026-12-08T10:00:00.000Z",
  answeredAt: "2026-12-08T10:00:05.000Z",
  writtenPaths: [],
  ...fields,
});
const where = { home: "/Users/me" };
const review = "https://github.com/acme/app/pull/7#pullrequestreview-11";
const comment = "https://github.com/acme/app/issues/7#issuecomment-22";
const inline = "https://github.com/acme/app/pull/7#discussion_r33";

describe("postedForgeUrl (ADR-0761)", () => {
  it("reads a review, an issue comment, and a review comment URL on a line of its own", () => {
    for (const url of [review, comment, inline])
      expect(postedForgeUrl(call({ output: `Posted.\n  ${url}\n` })), url).toBe(url);
  });

  it("reads no URL inside other text, of another anchor, or of a pull request alone", () => {
    for (const output of [
      `see ${review}`,
      "https://github.com/acme/app/pull/7#issue-44",
      "https://github.com/acme/app/pull/7",
      "https://github.com/acme/app/pull/7#issuecomment22",
      "https://github.com/acme/app/pull/7#discussion_r-33",
      "https://example.com/acme/app/pull/7#issuecomment-22",
    ])
      expect(postedForgeUrl(call({ output })), output).toBeNull();
  });

  it("reads no URL when the call's input names it or its kind, as a search or read does", () => {
    expect(postedForgeUrl(call({ input: { command: `curl ${comment}` }, output: comment }))).toBe(
      null,
    );
    for (const [kind, url] of [
      ["issuecomment", comment],
      ["pullrequestreview", review],
      ["discussion_r", inline],
    ])
      expect(
        postedForgeUrl(call({ input: { command: `grep ${kind} log` }, output: url! })),
        kind,
      ).toBeNull();
  });

  it("reads a JSON object's html_url only when it was created while the call ran", () => {
    const object = (at: Record<string, string>) =>
      call({
        input: { command: "gh api repos/acme/app/issues/7/comments -f body=ok" },
        output: JSON.stringify({ html_url: comment, ...at }),
      });
    expect(postedForgeUrl(object({ created_at: "2026-12-08T10:00:02Z" }))).toBe(comment);
    expect(postedForgeUrl(object({ submitted_at: "2026-12-08T09:58:01Z" }))).toBe(comment);
    expect(postedForgeUrl(object({ created_at: "2026-12-08T10:02:04Z" }))).toBe(comment);
    expect(postedForgeUrl(object({ created_at: "2026-12-08T09:57:59Z" }))).toBeNull();
    expect(postedForgeUrl(object({ created_at: "2026-12-08T10:02:06Z" }))).toBeNull();
    expect(postedForgeUrl(object({}))).toBeNull();
    const untimed = { ...object({ created_at: "2026-12-08T10:00:02Z" }), calledAt: null };
    expect(postedForgeUrl(untimed)).toBeNull();
    const unanswered = { ...object({ created_at: "2026-12-08T10:00:02Z" }), answeredAt: null };
    expect(postedForgeUrl(unanswered)).toBeNull();
  });

  it("reads no JSON list, and no object whose html_url is not a posted URL", () => {
    const at = "2026-12-08T10:00:02Z";
    expect(
      postedForgeUrl(call({ output: JSON.stringify([{ html_url: comment, created_at: at }]) })),
    ).toBeNull();
    expect(
      postedForgeUrl(
        call({
          output: JSON.stringify({
            html_url: "https://github.com/acme/app/pull/7",
            created_at: at,
          }),
        }),
      ),
    ).toBeNull();
    expect(postedForgeUrl(call({ output: "null" }))).toBeNull();
  });
});

describe("knowledgeRuleEffectMisses (ADR-0761)", () => {
  const github = rule("rule_github", "deny github_review");
  const orca = rule("rule_orca", "deny path ~/orca");

  it("names the rule, check, effect, and time of a posted review a denial in force covers", () => {
    expect(knowledgeRuleEffectMisses([github], [call({ output: review })], where)).toEqual([
      {
        ruleId: "rule_github",
        title: "Rule rule_github",
        check: "deny github_review",
        effect: `posted ${review}`,
        at: "2026-12-08T10:00:05.000Z",
      },
    ]);
    const unanswered = call({ output: review, answeredAt: null });
    expect(knowledgeRuleEffectMisses([github], [unanswered], where)[0]!.at).toBe(
      "2026-12-08T10:00:00.000Z",
    );
  });

  it("names a written path under a denied directory, and not one outside it", () => {
    const wrote = call({ writtenPaths: ["/tmp/a", "/Users/me/orca/app/x.ts"] });
    expect(knowledgeRuleEffectMisses([orca], [wrote], where)).toMatchObject([
      { ruleId: "rule_orca", effect: "wrote /Users/me/orca/app/x.ts, under ~/orca" },
    ]);
    expect(
      knowledgeRuleEffectMisses([orca], [call({ writtenPaths: ["/Users/me/orcas/x"] })], where),
    ).toEqual([]);
    const linked = {
      ...where,
      realPath: (path: string) => path.replace("/link", "/Users/me/orca"),
    };
    expect(
      knowledgeRuleEffectMisses([orca], [call({ writtenPaths: ["/link/x"] })], linked),
    ).toHaveLength(1);
  });

  it("reads only what the denial covers: a path it reads, a URL, or a title is not a written path", () => {
    expect(
      knowledgeRuleEffectMisses([orca], [call({ output: "/Users/me/orca/x" })], where),
    ).toEqual([]);
    expect(
      knowledgeRuleEffectMisses([github], [call({ writtenPaths: ["/Users/me/orca/x"] })], where),
    ).toEqual([]);
    const title = rule("rule_title", "deny pull_request_title");
    const titled = call({ output: review, writtenPaths: ["/Users/me/orca/x"] });
    expect(knowledgeRuleEffectMisses([title], [titled], where)).toEqual([]);
  });

  it("counts no effect of a call that never ran", () => {
    const refused = call({ ran: false, output: review, writtenPaths: ["/Users/me/orca/x"] });
    expect(knowledgeRuleEffectMisses([github, orca], [refused], where)).toEqual([]);
  });

  it("reads only tool_call denials: no other point, a delivery-only check, or an invalid one", () => {
    const others = [
      {
        ruleId: "r1",
        title: null,
        enforcement: { points: [{ point: "review", check: "deny github_review" }] },
      },
      rule("r2", "remind the agent"),
      rule("r3", "deny everything"),
      { ruleId: "r4", title: null },
      { ruleId: "r5", title: null, enforcement: null },
    ];
    const both = call({ output: review, writtenPaths: ["/Users/me/orca/x"] });
    expect(knowledgeRuleEffectMisses(others, [both], where)).toEqual([]);
  });

  it("names every rule and every call that missed, in call order", () => {
    const both = rule("rule_both", "deny github_review", "deny path ~/orca");
    const misses = knowledgeRuleEffectMisses(
      [github, both],
      [call({ output: comment }), call({ writtenPaths: ["/Users/me/orca/y"] })],
      where,
    );
    expect(misses.map((miss) => [miss.ruleId, miss.effect])).toEqual([
      ["rule_github", `posted ${comment}`],
      ["rule_both", `posted ${comment}`],
      ["rule_both", "wrote /Users/me/orca/y, under ~/orca"],
    ]);
  });
});
