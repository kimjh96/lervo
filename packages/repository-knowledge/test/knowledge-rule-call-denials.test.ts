import { describe, expect, it } from "vitest";

import {
  conventionalTitleProblem,
  knowledgeRuleCallBreach,
  knowledgeRuleCallDenial,
  knowledgeRuleCallRefusal,
  knowledgeRuleCallRefusalText,
  type KnowledgeRuleCallFacts,
} from "../src/knowledge-rule-call-denials.js";

const home = "/Users/noel";
const facts = (extra: Partial<KnowledgeRuleCallFacts>): KnowledgeRuleCallFacts => ({
  actions: [],
  githubUnread: null,
  namedPaths: ["/repo"],
  home,
  ...extra,
});

const rule = (ruleId: string, check: string, point = "tool_call") => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: [{ point, check }] },
});

describe("owner rule tool_call denials (ADR-0743)", () => {
  it("reads only the denials Lervo implements and leaves other checks to delivery", () => {
    expect(knowledgeRuleCallDenial("deny github_review")).toEqual({ name: "github_review" });
    expect(knowledgeRuleCallDenial("deny pull_request_title")).toEqual({
      name: "pull_request_title",
    });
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

  it("refuses a review or comment posted to GitHub and lets a Lervo review run", () => {
    const denial = { name: "github_review" } as const;
    expect(
      knowledgeRuleCallBreach(denial, facts({ actions: [{ action: "review", githubPost: true }] })),
    ).toContain("record the review in the Lervo work record");
    expect(knowledgeRuleCallBreach(denial, facts({ actions: [{ action: "review" }] }))).toBeNull();
    expect(knowledgeRuleCallBreach(denial, facts({ actions: [{ action: "merge" }] }))).toBeNull();
  });

  it("refuses a pull request title that is not a Conventional Commits header", () => {
    const denial = { name: "pull_request_title" } as const;
    const titled = (title: string) =>
      knowledgeRuleCallBreach(denial, facts({ actions: [{ action: "pull_request", title }] }));
    expect(titled("feat(cli): refuse tool calls an owner rule denies")).toBeNull();
    expect(titled("fix!: drop the old flag")).toBeNull();
    expect(titled("Refuse tool calls")).toContain("is not `type(scope): subject`");
    // A pull request edited without a new title keeps the one it has.
    expect(knowledgeRuleCallBreach(denial, facts({ actions: [{ action: "pull_request" }] }))).toBe(
      null,
    );
    // A title Lervo cannot read is refused, not let pass as if it were a header.
    expect(
      knowledgeRuleCallBreach(
        denial,
        facts({ actions: [{ action: "pull_request", titleUnknown: true }] }),
      ),
    ).toContain("it sets a pull request title Lervo cannot read");
    expect(conventionalTitleProblem("feature: x")).toContain("`feature` is not a type");
    expect(conventionalTitleProblem("fix(Cli): x")).toContain("is not `type(scope)");
    expect(conventionalTitleProblem("fix: Refuse x")).toBe(
      "its subject starts with a capital letter",
    );
    expect(conventionalTitleProblem("fix: refuse x.")).toBe("its subject ends with a period");
    expect(conventionalTitleProblem(`fix: ${"x".repeat(96)}`)).toContain("longer than 100");
    expect(conventionalTitleProblem(`fix: ${"x".repeat(95)}`)).toBeNull();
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

  it("refuses code it cannot read that names GitHub, for either GitHub denial", () => {
    const unread = facts({ githubUnread: "python3 -c\nimport os; os.system('gh pr review 1')" });
    for (const name of ["github_review", "pull_request_title"] as const)
      expect(knowledgeRuleCallBreach({ name }, unread)).toBe(
        "it runs code Lervo cannot read that could reach GitHub (`python3 -c import os; os.system('gh pr review 1')`), so Lervo cannot tell what it sends there; run the `gh` command itself",
      );
    expect(
      knowledgeRuleCallBreach({ name: "github_review" }, facts({ githubUnread: "x".repeat(200) })),
    ).toContain(`(\`${"x".repeat(119)}…\`)`);
    // A path denial reads paths alone.
    expect(knowledgeRuleCallBreach({ name: "path", under: "~/orca" }, unread)).toBeNull();
  });

  it("refuses a call it could not read rather than let it pass unchecked", () => {
    expect(knowledgeRuleCallBreach({ name: "github_review" }, facts({ actions: null }))).toContain(
      "could not classify the call",
    );
    expect(
      knowledgeRuleCallBreach({ name: "pull_request_title" }, facts({ actions: null })),
    ).toContain("could not classify the call");
    expect(
      knowledgeRuleCallBreach({ name: "path", under: "~/orca" }, facts({ namedPaths: null })),
    ).toContain("could not read which paths it reaches");
    // A path denial reads paths, not actions, so an unclassified call is still checked by them.
    expect(
      knowledgeRuleCallBreach({ name: "path", under: "~/orca" }, facts({ actions: null })),
    ).toBeNull();
  });

  it("names the first rule whose denial refuses the call, with its check", () => {
    const rules = [
      rule("rule_told", "before gh pr create"),
      rule("rule_review_point", "deny github_review", "review"),
      rule("rule_broken", "deny nothing"),
      rule("rule_titles", "deny pull_request_title"),
      rule("rule_reviews", "deny github_review"),
      { ruleId: "rule_none", title: null, enforcement: null },
    ];
    const call = facts({
      actions: [
        { action: "pull_request", title: "feat: x" },
        { action: "review", githubPost: true },
      ],
    });
    const refusal = knowledgeRuleCallRefusal(rules, call);
    expect(refusal).toEqual({
      ruleId: "rule_reviews",
      title: "Rule rule_reviews",
      check: "deny github_review",
      breach: expect.stringContaining("posts a review or comment to GitHub"),
    });
    expect(knowledgeRuleCallRefusalText(refusal!, true)).toBe(
      `Refused by owner rule rule_reviews (Rule rule_reviews): ${refusal!.breach}. The call did not run (deny github_review). Lervo recorded the refusal as this rule's tool_call result.`,
    );
    expect(knowledgeRuleCallRefusalText({ ...refusal!, title: null }, false)).toContain(
      "Refused by owner rule rule_reviews: ",
    );
    expect(knowledgeRuleCallRefusalText(refusal!, false)).toContain(
      "Lervo could not record the refusal; the call was refused all the same.",
    );
    expect(knowledgeRuleCallRefusal(rules, facts({ actions: [{ action: "commit" }] }))).toBeNull();
  });
});
