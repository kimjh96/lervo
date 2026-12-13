import { describe, expect, it } from "vitest";

import {
  knowledgeRuleCallBreach,
  knowledgeRuleCallDenial,
  knowledgeRuleCallRefusal,
  knowledgeRuleCallRefusalText,
  type KnowledgeRuleCallFacts,
} from "../src/knowledge-rule-call-denials.js";

const home = "/Users/noel";
const facts = (extra: Partial<KnowledgeRuleCallFacts>): KnowledgeRuleCallFacts => ({
  namedPaths: ["/repo"],
  home,
  ...extra,
});

const rule = (ruleId: string, check: string, point = "tool_call") => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: [{ point, check }] },
});

describe("owner rule tool_call denials (ADR-0743, as ADR-0808 amends it)", () => {
  it("reads only the denials Lervo implements and leaves other checks to delivery", () => {
    expect(knowledgeRuleCallDenial("deny path ~/orca/")).toEqual({ name: "path", under: "~/orca" });
    expect(knowledgeRuleCallDenial("deny path ~")).toEqual({ name: "path", under: "~" });
    expect(knowledgeRuleCallDenial("deny path /")).toEqual({ name: "path", under: "/" });
    expect(knowledgeRuleCallDenial("before gh pr create")).toBeNull();
    expect(knowledgeRuleCallDenial("")).toBeNull();
    for (const check of [
      "deny github_reviews",
      "deny path orca",
      "deny path ~other/x",
      "deny path /a b",
      "deny pull_request_title now",
      "deny ",
    ])
      expect({ check, denial: knowledgeRuleCallDenial(check) }).toEqual({
        check,
        denial: "invalid",
      });
  });

  it("reads a retired denial, which read command text, as a check that only delivers the rule", () => {
    for (const check of ["deny github_review", "deny pull_request_title"])
      expect({ check, denial: knowledgeRuleCallDenial(check) }).toEqual({ check, denial: null });
    const rules = [
      rule("rule_reviews", "deny github_review"),
      rule("rule_titles", "deny pull_request_title"),
    ];
    expect(knowledgeRuleCallRefusal(rules, facts({ namedPaths: null }))).toBeNull();
  });

  it("refuses a call that reaches under a denied directory, and only under it", () => {
    const orca = { name: "path", under: "~/orca" } as const;
    expect(
      knowledgeRuleCallBreach(orca, facts({ namedPaths: ["/repo", "/Users/noel/orca/x"] })),
    ).toBe("it reaches /Users/noel/orca/x, under ~/orca");
    expect(knowledgeRuleCallBreach(orca, facts({ namedPaths: ["/Users/noel/orca"] }))).toContain(
      "under ~/orca",
    );
    expect(
      knowledgeRuleCallBreach(orca, facts({ namedPaths: ["/Users/noel/orcas", "/Users/noel"] })),
    ).toBeNull();
    expect(
      knowledgeRuleCallBreach(
        { name: "path", under: "/srv/old" },
        facts({ namedPaths: ["/srv/old/a"] }),
      ),
    ).toContain("under /srv/old");
    // A glob pattern reaches the directory when some path it matches is under it.
    const old = { name: "path", under: "/w/old" } as const;
    for (const path of [
      "/w/o*/x",
      "/w/ol?/x",
      "/w/[o]ld/x",
      "/w/[!a]ld",
      "/w/*",
      "/w/**/x",
      "/W/O*",
    ])
      expect({ path, breach: knowledgeRuleCallBreach(old, facts({ namedPaths: [path] })) }).toEqual(
        {
          path,
          breach: `it reaches ${path}, under /w/old`,
        },
      );
    for (const path of ["/w/a*/x", "/w/x/*", "/w/ol?d", "/w/[!o]ld", "/v/*/x"])
      expect({ path, breach: knowledgeRuleCallBreach(old, facts({ namedPaths: [path] })) }).toEqual(
        {
          path,
          breach: null,
        },
      );
    // A link into the directory, or the directory's own link, reaches it once followed.
    const links: Record<string, string> = { "/w/link/x": "/w/old/x", "/w/old": "/real/old" };
    const realPath = (path: string) => links[path] ?? path;
    for (const path of ["/w/link/x", "/real/old/y"])
      expect(knowledgeRuleCallBreach(old, facts({ namedPaths: [path], realPath }))).toBe(
        `it reaches ${path}, under /w/old`,
      );
    expect(knowledgeRuleCallBreach(old, facts({ namedPaths: ["/w/link/x"] }))).toBeNull();
    // The Mac Lervo runs on takes `~/ORCA` as `~/orca`.
    expect(knowledgeRuleCallBreach(orca, facts({ namedPaths: ["/Users/Noel/ORCA/x"] }))).toBe(
      "it reaches /Users/Noel/ORCA/x, under ~/orca",
    );
  });

  it("refuses a call it could not read rather than let it pass unchecked", () => {
    expect(
      knowledgeRuleCallBreach({ name: "path", under: "~/orca" }, facts({ namedPaths: null })),
    ).toContain("could not read which paths it reaches");
  });

  it("names the first rule whose denial refuses the call, with its check", () => {
    const rules = [
      rule("rule_told", "before gh pr create"),
      rule("rule_review_point", "deny path ~/orca", "review"),
      rule("rule_broken", "deny nothing"),
      rule("rule_reviews", "deny github_review"),
      rule("rule_elsewhere", "deny path /srv"),
      rule("rule_orca", "deny path ~/orca"),
      { ruleId: "rule_none", title: null, enforcement: null },
    ];
    const call = facts({ namedPaths: ["/repo", "/Users/noel/orca/x"] });
    const refusal = knowledgeRuleCallRefusal(rules, call);
    expect(refusal).toEqual({
      ruleId: "rule_orca",
      title: "Rule rule_orca",
      check: "deny path ~/orca",
      breach: "it reaches /Users/noel/orca/x, under ~/orca",
    });
    expect(knowledgeRuleCallRefusalText(refusal!, true)).toBe(
      `Refused by owner rule rule_orca (Rule rule_orca): ${refusal!.breach}. The call did not run (deny path ~/orca). Lervo recorded the refusal as this rule's tool_call result.`,
    );
    expect(knowledgeRuleCallRefusalText({ ...refusal!, title: null }, false)).toContain(
      "Refused by owner rule rule_orca: ",
    );
    expect(knowledgeRuleCallRefusalText(refusal!, false)).toContain(
      "Lervo could not record the refusal; the call was refused all the same.",
    );
    expect(knowledgeRuleCallRefusal(rules, facts({}))).toBeNull();
  });
});
