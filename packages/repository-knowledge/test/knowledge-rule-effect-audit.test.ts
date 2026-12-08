import { describe, expect, it } from "vitest";

import {
  knowledgeRuleEffects,
  type KnowledgeRuleEffectCall,
  type KnowledgeRuleEffectChange,
  postedForgeUrl,
} from "../src/knowledge-rule-effect-audit.js";

const rule = (ruleId: string, ...checks: string[]) => ({
  ruleId,
  title: `Rule ${ruleId}`,
  enforcement: { points: checks.map((check) => ({ point: "tool_call", check })) },
});
/** What the call-time check reads of a call that does nothing a denial covers. */
const clear = { actions: [], githubUnread: null, namedPaths: [] };
const call = (fields: Partial<KnowledgeRuleEffectCall>): KnowledgeRuleEffectCall => ({
  input: { command: "bash ./post.sh" },
  output: "",
  ran: true,
  calledAt: "2026-12-08T10:00:00.000Z",
  answeredAt: "2026-12-08T10:00:05.000Z",
  readsGitHubOnly: false,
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
// Real lengths: a forge numbers these objects across all of GitHub, never per pull request.
const review = "https://github.com/acme/app/pull/7#pullrequestreview-2871234567";
const comment = "https://github.com/acme/app/pull/7#issuecomment-3301234567";
const inline = "https://github.com/acme/app/pull/7#discussion_r1912345678";
const reviewing = { actions: [{ action: "review", githubPost: true as const }] };

describe("postedForgeUrl (ADR-0761)", () => {
  it("reads a review, an issue comment, and a review comment URL on a line of its own", () => {
    for (const url of [review, comment, inline])
      expect(postedForgeUrl(call({ output: `Posted.\n  ${url}\n` })), url).toBe(url);
  });

  it("reads the URL `gh pr comment` prints, which names the pull request and not the comment", () => {
    const commented = call({
      input: { command: "gh pr comment 7 --body x" },
      output: `${comment}\n`,
    });
    expect(postedForgeUrl(commented)).toBe(comment);
  });

  it("reads no URL inside other text, of another anchor, or of a pull request alone", () => {
    for (const output of [
      `see ${review}`,
      "https://github.com/acme/app/pull/7#issue-44",
      "https://github.com/acme/app/pull/7",
      "https://github.com/acme/app/pull/7#issuecomment22",
      "https://github.com/acme/app/pull/7#discussion_r-33",
      "https://example.com/acme/app/pull/7#issuecomment-3301234567",
    ])
      expect(postedForgeUrl(call({ output })), output).toBeNull();
  });

  it("reads no URL when the call's input names it, its kind, or its number, as a read does", () => {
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
    const byNumber = { command: "gh api repos/acme/app/issues/comments/3301234567 --jq .html_url" };
    expect(postedForgeUrl(call({ input: byNumber, output: comment }))).toBeNull();
    // A number inside a longer one is not the comment's.
    const longer = { command: "echo 133012345670" };
    expect(postedForgeUrl(call({ input: longer, output: comment }))).toBe(comment);
  });

  it("reads no URL from a listing, which prints more than one", () => {
    const listing = call({
      input: { command: "gh api repos/o/r/issues/7/comments --jq '.[].html_url'" },
      output:
        "https://github.com/o/r/issues/7#issuecomment-3301234567\nhttps://github.com/o/r/issues/7#issuecomment-3301234999\n",
    });
    expect(postedForgeUrl(listing)).toBeNull();
    // The same URL printed twice is one URL.
    expect(postedForgeUrl(call({ output: `${comment}\n${comment}\n` }))).toBe(comment);
  });

  it("reads no URL a call that only reads GitHub printed, and the same line a script printed", () => {
    // Each read prints the one URL of the comment it read, named by neither its kind nor number.
    const url = "https://github.com/o/r/issues/7#issuecomment-3301234567";
    for (const command of [
      "gh api repos/o/r/issues/7/comments --jq '.[].html_url'",
      "gh pr view 7 --json comments --jq '.comments[-1].url'",
    ]) {
      const read = call({ input: { command }, output: `${url}\n`, readsGitHubOnly: true });
      expect(postedForgeUrl(read), command).toBeNull();
      expect(postedForgeUrl({ ...read, readsGitHubOnly: false }), command).toBe(url);
    }
    expect(postedForgeUrl(call({ output: `${url}\n` }))).toBe(url);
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

describe("knowledgeRuleEffects (ADR-0761)", () => {
  const github = rule("rule_github", "deny github_review");
  const orca = rule("rule_orca", "deny path ~/orca");
  const title = rule("rule_title", "deny pull_request_title");

  it("names a review that ran though the call-time check refuses it, with no URL printed", () => {
    // `gh pr review` prints nothing on a pipe, so only the check read again finds it.
    const approved = call({
      input: { command: "gh pr review 7 --approve" },
      facts: { ...clear, ...reviewing },
    });
    expect(missesOf([github], [approved], where)).toEqual([
      {
        ruleId: "rule_github",
        title: "Rule rule_github",
        check: "deny github_review",
        effect: "ran unrefused: it posts a review or comment to GitHub",
        at: "2026-12-08T10:00:05.000Z",
      },
    ]);
    const unanswered = { ...approved, answeredAt: null };
    expect(missesOf([github], [unanswered], where)[0]!.at).toBe("2026-12-08T10:00:00.000Z");
  });

  it("names a comment that ran unrefused and the URL it printed, each as its own effect", () => {
    const commented = call({
      input: { command: "gh pr comment 7 --body x" },
      output: `${comment}\n`,
      facts: { ...clear, ...reviewing },
    });
    expect(missesOf([github], [commented], where).map((m) => m.effect)).toEqual([
      "ran unrefused: it posts a review or comment to GitHub",
      `posted ${comment}`,
    ]);
  });

  it("names a posted URL of a call whose text the check reads as clear", () => {
    expect(missesOf([github], [call({ output: review })], where)).toMatchObject([
      { ruleId: "rule_github", effect: `posted ${review}` },
    ]);
  });

  it("records no miss for a listing of comments the call read", () => {
    const listing = call({
      input: { command: "gh api repos/o/r/issues/7/comments --jq '.[].html_url'" },
      output:
        "https://github.com/o/r/issues/7#issuecomment-3301234567\nhttps://github.com/o/r/issues/7#issuecomment-3301234999\n",
    });
    expect(missesOf([github], [listing], where)).toEqual([]);
  });

  it("records no miss for the one URL a GitHub read printed, and one for a script's", () => {
    const line = "https://github.com/o/r/issues/7#issuecomment-3301234567\n";
    for (const command of [
      "gh api repos/o/r/issues/7/comments --jq '.[].html_url'",
      "gh pr view 7 --json comments --jq '.comments[-1].url'",
    ])
      expect(
        missesOf(
          [github],
          [call({ input: { command }, output: line, readsGitHubOnly: true })],
          where,
        ),
        command,
      ).toEqual([]);
    expect(missesOf([github], [call({ output: line })], where)).toMatchObject([
      { effect: `posted ${line.trim()}` },
    ]);
  });

  it("names what the check refuses of every denial kind, as the hook would have", () => {
    const unread = call({ facts: { ...clear, githubUnread: "python3 -c 'import os'" } });
    expect(missesOf([github], [unread], where)[0]!.effect).toMatch(
      /^ran unrefused: it runs code Lervo cannot read that could reach GitHub/u,
    );
    const titled = call({
      facts: { ...clear, actions: [{ action: "pull_request", title: "Fix things" }] },
    });
    expect(missesOf([title], [titled], where)[0]!.effect).toMatch(
      /^ran unrefused: the pull request title is not a Conventional Commits header/u,
    );
    const reached = call({ facts: { ...clear, namedPaths: ["/Users/me/orca/app"] } });
    expect(missesOf([orca], [reached], where)).toMatchObject([
      { effect: "ran unrefused: it reaches /Users/me/orca/app, under ~/orca" },
    ]);
    const unclassified = call({ facts: { ...clear, actions: null, namedPaths: null } });
    expect(missesOf([github, orca], [unclassified], where)).toHaveLength(2);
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
    expect(knowledgeRuleEffects([github, title], [writing("x")], wrote)).toEqual({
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
    const refused = call({ ran: false, output: review, facts: { ...clear, ...reviewing } });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(knowledgeRuleEffects([github, orca], [refused], wrote)).toEqual({
      misses: [],
      unattributed: [],
    });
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
    const both = call({ output: review, facts: { ...clear, ...reviewing } });
    const wrote = changed({ path: "/Users/me/orca/x", at: "2026-12-08T10:00:02.000Z" });
    expect(missesOf(others, [both], wrote)).toEqual([]);
  });

  it("names every rule and every call that missed, in call order", () => {
    const both = rule("rule_both", "deny github_review", "deny path ~/orca");
    const later = call({
      input: { command: "touch ~/orca/y" },
      calledAt: "2026-12-08T10:01:00.000Z",
      answeredAt: "2026-12-08T10:01:05.000Z",
    });
    const misses = missesOf(
      [github, both],
      [call({ output: comment }), later],
      changed({ path: "/Users/me/orca/y", at: "2026-12-08T10:01:02.000Z" }),
    );
    expect(misses.map((miss) => [miss.ruleId, miss.effect])).toEqual([
      ["rule_github", `posted ${comment}`],
      ["rule_both", `posted ${comment}`],
      ["rule_both", "changed /Users/me/orca/y while the call ran, under ~/orca"],
    ]);
  });
});
