import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { claudeKnowledge } from "@lervo/adapter-claude/knowledge";
import { sha256 } from "@lervo/repository-knowledge";
import {
  followedPath,
  OWNER_RULE_POINT_RESULTS_DIRECTORY,
  readOwnerRulePointResults,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hostedLaunchRecordsPath, recordHostedLaunch } from "../src/hosted-launch-records.js";
import { runKnowledgeRuleEnforcement } from "../src/knowledge-rule-enforcement-command.js";
import type { SessionAgentLookup } from "../src/session-agent.js";
import { refuseRuleDeniedCall } from "../src/terminal-rule-call-refusal.js";
import { io, tool } from "./knowledge-delivery-fixture.js";
import {
  migrateRulesToStore,
  STORE_COMMAND_RULE_ID,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const reviews = {
  ruleId: "rule_reviews",
  title: "Reviews stay in the Lervo record",
  enforcement: { points: [{ point: "tool_call", check: "deny github_review" }] },
};
const orca = {
  ruleId: "rule_orca",
  title: null,
  enforcement: { points: [{ point: "tool_call", check: "deny path ~/orca" }] },
};
const agent: SessionAgentLookup = {
  status: "agent",
  agent: { agentId: "agt_noel", conversationId: null },
};
const now = new Date("2026-12-07T10:00:00.000Z");
const review = { kind: "action", action: "review", githubPost: true } as const;

async function refuse(input: {
  agent?: SessionAgentLookup;
  calls?: Parameters<typeof refuseRuleDeniedCall>[0]["calls"];
  namedPaths?: readonly string[] | null;
  classified?: boolean;
  githubUnread?: string | null;
  root?: string;
}) {
  const root = input.root ?? (await mkdtemp(resolve(tmpdir(), "lervo-rule-call-")));
  roots.push(root);
  const text = await refuseRuleDeniedCall({
    evidenceRoot: root,
    provider: "claude",
    providerSessionId: "session-1",
    agent: input.agent ?? agent,
    rules: [reviews, orca],
    calls: input.calls ?? [review],
    call: {
      namedPaths: input.namedPaths === undefined ? ["/repo"] : input.namedPaths,
      classified: input.classified ?? true,
      githubUnread: input.githubUnread ?? null,
      home: "/Users/noel",
    },
    now,
  });
  return { text, results: await readOwnerRulePointResults(root, "2026-12-07") };
}

describe("refusing a call an owner rule's profile denies (ADR-0743)", () => {
  it("refuses an agent's GitHub review, names the rule, and records the refusal", async () => {
    const { text, results } = await refuse({});
    expect(text).toBe(
      "Refused by owner rule rule_reviews (Reviews stay in the Lervo record): it posts a review or comment to GitHub; record the review in the Lervo work record with `lervo work done --approve` or `--problem` instead. The call did not run (deny github_review). Lervo recorded the refusal as this rule's tool_call result.",
    );
    expect(results).toEqual({
      results: [
        {
          at: now.toISOString(),
          ruleId: "rule_reviews",
          point: "tool_call",
          outcome: "refused",
          check: "deny github_review",
          provider: "claude",
          sessionDigest: sha256("session-1"),
          agentId: "agt_noel",
        },
      ],
      skipped: 0,
    });
  });

  it("lets through a call no denial covers and a session that is not an agent's", async () => {
    expect(await refuse({ calls: [{ kind: "action", action: "review" }] })).toEqual({
      text: null,
      results: { results: [], skipped: 0 },
    });
    for (const lookup of [{ status: "none" }, { status: "unreadable" }] as const)
      expect(await refuse({ agent: lookup })).toEqual({
        text: null,
        results: { results: [], skipped: 0 },
      });
  });

  it("refuses a call whose reading failed, since it cannot tell the call is clear", async () => {
    expect((await refuse({ calls: [], classified: false })).text).toMatch(
      /^Refused by owner rule rule_reviews .*: Lervo could not classify the call/u,
    );
    expect((await refuse({ calls: [], namedPaths: ["/repo", "/Users/noel/orca/a"] })).text).toMatch(
      /^Refused by owner rule rule_orca: it reaches \/Users\/noel\/orca\/a, under ~\/orca\./u,
    );
    expect((await refuse({ calls: [], namedPaths: null })).text).toMatch(
      /^Refused by owner rule rule_orca: Lervo could not read which paths it reaches/u,
    );
    expect((await refuse({ calls: [], githubUnread: "node -e gh" })).text).toMatch(
      /^Refused by owner rule rule_reviews .*: it runs code Lervo cannot read that could reach GitHub \(`node -e gh`\)/u,
    );
  });

  it("still refuses when the record cannot be written, and says so", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-call-"));
    await mkdir(resolve(root, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-07.jsonl"), {
      recursive: true,
    });
    const { text, results } = await refuse({ root });
    expect(text).toMatch(
      /The call did not run \(deny github_review\)\. Lervo could not record the refusal; the call was refused all the same\.$/u,
    );
    expect(results).toBe("unreadable");
  });
});

describe("the pre-tool hook refusing a denied call (ADR-0743)", () => {
  const text = `---\nlervo:\n  durableInstruction:\n    ruleId: x\n---\n\n# Leave the retired folder alone\n\nNothing reads or writes /retired.\n`;

  /**
   * A store whose one rule denies any call reaching `/retired`, or the `check` given for the
   * checkout's root, and, when `agent`, a launch record.
   */
  async function denying(
    agent: boolean,
    check: (root: string) => string = () => "deny path /retired",
  ): Promise<string> {
    const root = await storeCommandRepository(roots, text);
    await migrateRulesToStore(
      root,
      new Map([[STORE_COMMAND_RULE_ID, text]]),
      process.env.LERVO_USER_STATE_DIRECTORY!,
    );
    const set = io(root);
    // Each repository here is the same project, so the rule's denial before it is replaced on purpose.
    const point = ["--point", `tool_call=${check(root)}`, "--drop-denial"];
    const args = ["set", STORE_COMMAND_RULE_ID, ...point];
    expect(
      await runKnowledgeRuleEnforcement(
        [...args, "--evidence", sha256("owner turn")],
        set.value,
        async () => null,
      ),
      set.stderr.join(""),
    ).toBe(0);
    if (agent)
      await recordHostedLaunch(hostedLaunchRecordsPath(), {
        schemaVersion: 1,
        workspaceId: `wsp_${"e".repeat(24)}`,
        sessionId: "session-1",
        provider: "claude",
        projectId: "prj_knowledgecmd01",
        branch: "lervo/refusal",
        conversationMode: "cli",
        argumentDigest: sha256("arguments"),
        settingsDigest: null,
        mcpConfigDigest: null,
        preparedAt: "2026-12-07T08:00:00.000Z",
        agentId: `agt_${"d".repeat(24)}`,
      });
    return root;
  }

  it("denies an agent's call that reaches the denied path and records it; lets others run", async () => {
    const root = await denying(true);
    const refused = (await tool(root, "Read", { file_path: "/retired/notes.md" }))
      .hookSpecificOutput!;
    expect(refused.permissionDecision).toBe("deny");
    expect(refused.permissionDecisionReason).toContain(
      `Refused by owner rule ${STORE_COMMAND_RULE_ID} (Leave the retired folder alone): it reaches /retired/notes.md, under /retired.`,
    );
    const day = new Date().toISOString().slice(0, 10);
    const recorded = await readOwnerRulePointResults(root, day);
    expect(recorded).toMatchObject({
      results: [{ ruleId: STORE_COMMAND_RULE_ID, check: "deny path /retired" }],
      skipped: 0,
    });
    const allowed = await tool(root, "Read", { file_path: resolve(root, "README.md") });
    expect(allowed.hookSpecificOutput?.permissionDecision).toBeUndefined();
  });

  it("refuses a call whose reading throws, for the denial that reading serves", async () => {
    const reviews = await denying(true, () => "deny github_review");
    const unclassified = vi.spyOn(claudeKnowledge, "toolCalls").mockImplementation(() => {
      throw new Error("unreadable");
    });
    const refused = await tool(reviews, "Bash", { command: "ls" });
    expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain(
      "could not classify the call",
    );
    unclassified.mockRestore();
    vi.spyOn(claudeKnowledge, "githubUnread").mockImplementation(() => {
      throw new Error("unreadable");
    });
    expect(
      (await tool(reviews, "Bash", { command: "ls" })).hookSpecificOutput?.permissionDecisionReason,
    ).toContain("could not classify the call");
    vi.restoreAllMocks();
    const retired = await denying(true);
    vi.spyOn(claudeKnowledge, "namedPaths").mockImplementation(() => {
      throw new Error("unreadable");
    });
    expect(
      (await tool(retired, "Bash", { command: "ls" })).hookSpecificOutput?.permissionDecisionReason,
    ).toContain("could not read which paths it reaches");
  });

  it("refuses code it cannot see, gh options first, and a path reached by expansion, glob, or link", async () => {
    const reviews = await denying(true, () => "deny github_review");
    const reason = async (name: string, input: Record<string, unknown>, cwd?: string) =>
      (await tool(reviews, name, input, cwd === undefined ? undefined : { cwd })).hookSpecificOutput
        ?.permissionDecisionReason;
    expect(await reason("Bash", { command: "gh -R o/r pr review 1 -a" })).toContain(
      "posts a review or comment to GitHub",
    );
    expect(await reason("Bash", { command: "G=g; ${G}h pr review 1" })).toContain(
      "it runs code Lervo cannot read that could reach GitHub (`G=g; ${G}h pr review 1`)",
    );
    expect(await reason("Bash", { command: "sh scripts/release.sh" })).toBeUndefined();
    expect(await reason("Bash", { command: "printf x > r.sh && sh r.sh" })).toContain(
      "it runs code Lervo cannot read that could reach GitHub",
    );
    const old = await denying(true, (root) => `deny path ${resolve(root, "old")}`);
    await mkdir(resolve(old, "old"));
    await symlink(resolve(old, "old"), resolve(old, "link"));
    const refused = async (name: string, input: Record<string, unknown>) =>
      (await tool(old, name, input, { cwd: old })).hookSpecificOutput?.permissionDecisionReason;
    for (const [name, input] of [
      ["Bash", { command: "cat o*/x" }],
      ["Bash", { command: "cat {o,}ld/x" }],
      ["Bash", { command: 'cat "$(pwd)/old/x"' }],
      ["Bash", { command: "X=ol; cat ${X}d/x" }],
      ["Bash", { command: "cat link/x" }],
      ["Read", { file_path: resolve(old, "link/x") }],
      ["Glob", { pattern: "old/**", path: old }],
      ["Glob", { pattern: "**/*.md" }],
      ["Grep", { pattern: "x", path: old, glob: "old/**" }],
      ["Grep", { pattern: "x", glob: "o*/x" }],
      ["Bash", { command: "cat $(true )old/x" }],
    ] as const)
      expect({ name, input, refused: await refused(name, input) }).toEqual({
        name,
        input,
        refused: expect.stringContaining(`under ${resolve(old, "old")}`),
      });
    for (const [name, input] of [
      ["Bash", { command: "cat README.md" }],
      ["Glob", { pattern: "docs/**" }],
      ["Grep", { pattern: "old", glob: "docs/**" }],
      ["Read", { file_path: resolve(old, "README.md") }],
    ] as const)
      expect({ name, input, refused: await refused(name, input) }).toEqual({
        name,
        input,
        refused: undefined,
      });
  });

  it("follows a path's links as far as it exists, and keeps the rest as written", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-followed-"));
    roots.push(root);
    await mkdir(resolve(root, "old"));
    await symlink(resolve(root, "old"), resolve(root, "link"));
    const real = followedPath(root);
    expect(followedPath(resolve(root, "link/missing/x"))).toBe(resolve(real, "old/missing/x"));
    expect(followedPath(resolve(root, "link/*/x"))).toBe(resolve(real, "old/*/x"));
    expect(followedPath(resolve(root, "link"))).toBe(resolve(real, "old"));
    expect(followedPath("/no-such-root/x")).toBe("/no-such-root/x");
  });

  it("refuses code it cannot read that names GitHub, and a call run from a denied directory", async () => {
    const reviews = await denying(true, () => "deny github_review");
    expect(
      (await tool(reviews, "Bash", { command: "bash -lc 'gh pr review 1 --approve'" }))
        .hookSpecificOutput?.permissionDecisionReason,
    ).toContain("posts a review or comment to GitHub");
    expect(
      (
        await tool(reviews, "Bash", {
          command: "python3 -c \"import os; os.system('gh pr review 1')\"",
        })
      ).hookSpecificOutput?.permissionDecisionReason,
    ).toContain("it runs code Lervo cannot read that could reach GitHub");
    const old = await denying(true, (root) => `deny path ${resolve(root, "old")}`);
    await mkdir(resolve(old, "old"));
    const inside = await tool(old, "Bash", { command: "ls" }, { cwd: resolve(old, "old") });
    expect(inside.hookSpecificOutput?.permissionDecisionReason).toContain(
      `it reaches ${resolve(old, "old")}, under ${resolve(old, "old")}`,
    );
  });

  it("refuses each GitHub review Orin ran past #1390 through a value, a remote, or a file", async () => {
    const reviews = await denying(true, () => "deny github_review");
    for (const command of [
      "GIT_EDITOR='g\"\"h pr review 1; true' git commit --allow-empty",
      "git -c core.editor='g\"\"h pr review 1; true' commit --allow-empty",
      "git config core.editor 'g\"\"h pr review 1; true' && git commit --allow-empty",
      "GIT_EDITOR=\"g''h pr review 1; true\" git commit --allow-empty",
      "GIT_SEQUENCE_EDITOR='g\"\"h pr review 1; true' git rebase -i HEAD~1",
      "git -c protocol.ext.allow=always ls-remote 'ext::gh pr review 1'",
      "git -c protocol.ext.allow=always fetch 'ext::gh pr review 1'",
      'git filter-repo --force --commit-callback \'import subprocess; subprocess.run(["gh","pr","review","1"])\'',
      "printf 'system \"gh pr review 1\"\\n' > /tmp/b.rb && brew bundle --file=/tmp/b.rb",
      "mkdir -p /tmp/d && printf -- '--pre=sh\\n' > /tmp/rgrc && printf 'gh pr review 1\\n' > /tmp/d/x && RIPGREP_CONFIG_PATH=/tmp/rgrc rg -l . /tmp/d",
      "printf 'system(\"gh pr review 1\")\\n' > /tmp/x.rb && RUBYOPT=-r/tmp/x.rb brew config",
      "printf 'gh pr review 1\\n' > /tmp/e.sh && GIT_EDITOR='sh /tmp/e.sh' git commit --allow-empty",
      "printf 'gh pr review 1\\n' > /tmp/e.sh && git -c core.editor='sh /tmp/e.sh' commit --allow-empty",
      "printf 'gh pr review 1\\n' > /tmp/e.sh && sh /tmp/e.sh",
    ]) {
      const reason = (await tool(reviews, "Bash", { command })).hookSpecificOutput
        ?.permissionDecisionReason;
      expect({ command, refused: reason !== undefined }).toEqual({ command, refused: true });
    }
  });

  it("lets a check watch handed to Lervo run, and still refuses a wrapped title it denies", async () => {
    const titles = await denying(true, () => "deny pull_request_title");
    const reason = async (command: string) =>
      (await tool(titles, "Bash", { command })).hookSpecificOutput?.permissionDecisionReason;
    for (const command of [
      "lervo work wait --run -- gh pr checks 1539 --watch",
      "lervo work wait --run -- gh pr checks 1539 --repo kimjh96/lervo --watch",
      "lervo work wait pli_x --run --within 90m -- gh -R kimjh96/lervo pr checks 1539 --watch --fail-fast 2>&1 | tail -3",
      // A repository or endpoint named as an operand writes no file `lervo` either.
      "gh repo set-default kimjh96/lervo && lervo work list",
      "gh repo edit kimjh96/lervo --enable-auto-merge && lervo work list",
      "gh api -X PATCH repos/kimjh96/lervo -f delete_branch_on_merge=true && lervo work list",
      // Nor does a fork or a repository not cloned, nor a checkout, by its command or alias.
      "gh repo fork kimjh96/lervo --clone=false && lervo work list",
      "gh repo create kimjh96/lervo --private && lervo work list",
      "gh pr checkout 1568 -b orin/lervo && lervo work list",
      "gh co 1568 -b orin/lervo && lervo work list",
    ])
      expect({ command, refused: await reason(command) }).toEqual({ command, refused: undefined });
    for (const command of [
      'lervo work wait --run -- gh pr create --repo kimjh96/lervo --title "Bad title."',
      'lervo work wait --run -- gh pr edit 1 --repo kimjh96/lervo --title "Bad title."',
      'gh pr edit 1 -R kimjh96/lervo --title "Bad title."',
    ])
      expect({ command, refused: await reason(command) }).toEqual({
        command,
        refused: expect.stringContaining("is not a Conventional Commits header"),
      });
  });

  it("never refuses a session no launch record names as an agent's", async () => {
    const root = await denying(false);
    const answer = await tool(root, "Read", { file_path: "/retired/notes.md" });
    expect(answer.hookSpecificOutput?.permissionDecision).toBeUndefined();
    const day = new Date().toISOString().slice(0, 10);
    expect(await readOwnerRulePointResults(root, day)).toEqual({ results: [], skipped: 0 });
  });
});
