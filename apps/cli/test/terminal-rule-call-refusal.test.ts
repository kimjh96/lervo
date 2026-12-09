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

/** A rule whose denial ADR-0808 retired: its point only delivers the rule. */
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

async function refuse(input: {
  agent?: SessionAgentLookup;
  namedPaths?: readonly string[] | null;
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
    call: {
      namedPaths:
        input.namedPaths === undefined ? ["/repo", "/Users/noel/orca/a"] : input.namedPaths,
      home: "/Users/noel",
    },
    now,
  });
  return { text, results: await readOwnerRulePointResults(root, "2026-12-07") };
}

describe("refusing a call an owner rule's profile denies (ADR-0743, ADR-0808)", () => {
  it("refuses an agent's call that reaches a denied path, names the rule, and records the refusal", async () => {
    const { text, results } = await refuse({});
    expect(text).toBe(
      "Refused by owner rule rule_orca: it reaches /Users/noel/orca/a, under ~/orca. The call did not run (deny path ~/orca). Lervo recorded the refusal as this rule's tool_call result.",
    );
    expect(results).toEqual({
      results: [
        {
          at: now.toISOString(),
          ruleId: "rule_orca",
          point: "tool_call",
          outcome: "refused",
          check: "deny path ~/orca",
          provider: "claude",
          sessionDigest: sha256("session-1"),
          agentId: "agt_noel",
        },
      ],
      skipped: 0,
    });
  });

  it("lets through a call no denial covers and a session that is not an agent's", async () => {
    expect(await refuse({ namedPaths: ["/repo"] })).toEqual({
      text: null,
      results: { results: [], skipped: 0 },
    });
    for (const lookup of [{ status: "none" }, { status: "unreadable" }] as const)
      expect(await refuse({ agent: lookup })).toEqual({
        text: null,
        results: { results: [], skipped: 0 },
      });
  });

  it("refuses a call whose paths it could not read, since it cannot tell the call stays out", async () => {
    expect((await refuse({ namedPaths: null })).text).toMatch(
      /^Refused by owner rule rule_orca: Lervo could not read which paths it reaches/u,
    );
  });

  it("still refuses when the record cannot be written, and says so", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-rule-call-"));
    await mkdir(resolve(root, OWNER_RULE_POINT_RESULTS_DIRECTORY, "2026-12-07.jsonl"), {
      recursive: true,
    });
    const { text, results } = await refuse({ root });
    expect(text).toMatch(
      /The call did not run \(deny path ~\/orca\)\. Lervo could not record the refusal; the call was refused all the same\.$/u,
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

  it("refuses a call whose path reading throws, and a retired denial refuses nothing", async () => {
    const reviews = await denying(true, () => "deny github_review");
    vi.spyOn(claudeKnowledge, "toolCalls").mockImplementation(() => {
      throw new Error("unreadable");
    });
    expect(
      (await tool(reviews, "Bash", { command: "ls" })).hookSpecificOutput?.permissionDecision,
    ).toBeUndefined();
    vi.restoreAllMocks();
    const retired = await denying(true);
    vi.spyOn(claudeKnowledge, "namedPaths").mockImplementation(() => {
      throw new Error("unreadable");
    });
    expect(
      (await tool(retired, "Bash", { command: "ls" })).hookSpecificOutput?.permissionDecisionReason,
    ).toContain("could not read which paths it reaches");
  });

  it("refuses a path a field names, by glob or link, and the directory a shell call runs in", async () => {
    const old = await denying(true, (root) => `deny path ${resolve(root, "old")}`);
    await mkdir(resolve(old, "old"));
    await symlink(resolve(old, "old"), resolve(old, "link"));
    const refused = async (name: string, input: Record<string, unknown>, cwd = old) =>
      (await tool(old, name, input, { cwd })).hookSpecificOutput?.permissionDecisionReason;
    for (const [name, input] of [
      ["Read", { file_path: resolve(old, "link/x") }],
      ["Glob", { pattern: "old/**", path: old }],
      ["Glob", { pattern: "**/*.md" }],
      ["Grep", { pattern: "x", path: old, glob: "old/**" }],
      ["Grep", { pattern: "x", glob: "o*/x" }],
    ] as const)
      expect({ name, input, refused: await refused(name, input) }).toEqual({
        name,
        input,
        refused: expect.stringContaining(`under ${resolve(old, "old")}`),
      });
    expect(await refused("Bash", { command: "ls" }, resolve(old, "old"))).toContain(
      `it reaches ${resolve(old, "old")}, under ${resolve(old, "old")}`,
    );
    // A shell command's text is not read (ADR-0808): the path it names is the turn judge's to read.
    for (const [name, input] of [
      ["Bash", { command: "cat old/x" }],
      ["Bash", { command: "cat o*/x" }],
      ["Bash", { command: "cat link/x" }],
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

  it("refuses no command by its text under a retired denial, as the calls it refused wrongly show", async () => {
    for (const check of ["deny github_review", "deny pull_request_title"]) {
      const root = await denying(true, () => check);
      for (const command of [
        "gh pr review 1 --approve",
        "bash -lc 'gh pr review 1 --approve'",
        "python3 -c \"import os; os.system('gh pr review 1')\"",
        'gh pr edit 1 --title "Bad title."',
        // Legitimate calls the text denials refused (pli_5efddb55, pli_e3b3a5b1, ADR-0808).
        "git update-ref -d refs/heads/old",
        "lervo work wait --run -- gh pr checks 1539 --watch",
        "sed -i '' 's|a|b|' docs/x.md",
        "node -e \"require('fs').writeFileSync('x', 'y')\"",
      ]) {
        // The first call a rule is delivered at may be held to show it (ADR-0687); none is refused.
        const reason = (await tool(root, "Bash", { command })).hookSpecificOutput
          ?.permissionDecisionReason;
        expect({ check, command, refused: reason?.includes("Refused by owner rule") }).not.toEqual({
          check,
          command,
          refused: true,
        });
      }
      const day = new Date().toISOString().slice(0, 10);
      expect(await readOwnerRulePointResults(root, day)).toEqual({ results: [], skipped: 0 });
    }
  });

  it("never refuses a session no launch record names as an agent's", async () => {
    const root = await denying(false);
    const answer = await tool(root, "Read", { file_path: "/retired/notes.md" });
    expect(answer.hookSpecificOutput?.permissionDecision).toBeUndefined();
    const day = new Date().toISOString().slice(0, 10);
    expect(await readOwnerRulePointResults(root, day)).toEqual({ results: [], skipped: 0 });
  });
});
