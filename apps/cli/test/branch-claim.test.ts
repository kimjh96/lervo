// Branch claims through the claim hook (Lervo ADE coordination, "Branch claims"): two live
// conversations of one registered repository, each with its branch pushed to a bare remote.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { branchFindingsAtStop } from "../src/branch-claim-recheck.js";
import { ClaimLog, claimLogPath } from "../src/claim-log.js";
import { retireHostedWorkspace } from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { answerClaimHook } from "../src/write-claims.js";
import { claimFixture, git, type ClaimFixture } from "./conversation-claim-fixture.js";

const execute = promisify(execFile);

let app: ClaimFixture;
/** The first conversation's branch, "Log format", led by Arin. */
let logFormat: string;

beforeAll(async () => {
  app = await claimFixture();
  const remote = resolve(app.root, "remote.git");
  await execute("git", ["init", "-q", "--bare", "--initial-branch", "main", remote]);
  await git(app.repository, "remote", "add", "origin", remote);
  await git(app.repository, "push", "-q", "-u", "origin", "main");
  await git(app.repository, "remote", "set-head", "origin", "main");
  logFormat = await git(app.first.worktree, "symbolic-ref", "--short", "HEAD");
  await git(app.first.worktree, "push", "-q", "-u", "origin", "HEAD");
  await git(app.second.worktree, "push", "-q", "-u", "origin", "HEAD");
}, 120_000);

afterAll(async () => {
  await app.cleanup();
});

let toolUses = 0;

function hookInput(sessionId: string, cwd: string, toolName: string, toolInput: object) {
  const parsed = parseTerminalHookIngress(
    JSON.stringify({
      hook_event_name: "PreToolUse",
      session_id: sessionId,
      tool_name: toolName,
      tool_input: toolInput,
      tool_use_id: `toolu_${(toolUses += 1)}`,
      cwd,
    }),
  );
  if (parsed.event !== "PreToolUse") throw new Error("not a pre-tool input");
  return parsed;
}

type Conversation = ClaimFixture["first"];

/** What the claim hook prints for `command` in the conversation's worktree. */
function bash(
  conversation: Conversation,
  command: string,
  options: Parameters<typeof answerClaimHook>[3] = {},
) {
  const input = hookInput(conversation.sessionId, conversation.worktree, "Bash", { command });
  return answerClaimHook(input, "claude", conversation.worktree, options);
}

function denial(answer: string): string | null {
  const output = JSON.parse(answer) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
  return output.hookSpecificOutput?.permissionDecision === "deny"
    ? output.hookSpecificOutput.permissionDecisionReason!
    : null;
}

function notice(answer: string): string | null {
  const output = JSON.parse(answer) as { hookSpecificOutput?: { additionalContext?: string } };
  return output.hookSpecificOutput?.additionalContext ?? null;
}

function entriesOf(sessionId: string) {
  const log = ClaimLog.openExisting(claimLogPath())!;
  try {
    const since = "1970-01-01T00:00:00.000Z";
    return [...log.refusedSince(sessionId, since), ...log.deferredSince(sessionId, since)];
  } finally {
    log.close();
  }
}

describe("a branch another live conversation holds", () => {
  it("refuses each push form and names the conversation and its agent", async () => {
    for (const command of [
      `git push origin HEAD:${logFormat}`,
      `git push origin HEAD:refs/heads/${logFormat}`,
      `git push --force origin HEAD:${logFormat}`,
      `git push origin +HEAD:${logFormat}`,
      `git push --force-with-lease origin HEAD:${logFormat}`,
      `git push origin --delete ${logFormat}`,
    ]) {
      const reason = denial(await bash(app.second, command));
      expect(reason, command).toContain("Lervo stopped this push.");
      expect(reason).toContain(`Branch \`${logFormat}\` on \`origin\``);
      expect(reason).toContain(`"Log format" (\`${app.first.workspaceId}\`)`);
      expect(reason).toContain("Mention @Arin in the room");
      expect(reason).toContain("wait until that conversation is retired");
    }
    const refused = entriesOf(app.second.sessionId).at(-1)!;
    expect(refused).toMatchObject({
      decision: "deny",
      code: "branch_held",
      paths: [],
      holder: { agentId: app.first.leadAgentId, workspaceId: app.first.workspaceId },
      branch: { remote: "origin", name: logFormat },
    });
  });

  it("refuses a detached switch and a checkout of its remote-tracking branch", async () => {
    for (const command of [
      `git switch --detach origin/${logFormat}`,
      `git checkout origin/${logFormat}`,
    ]) {
      const reason = denial(await bash(app.second, command));
      expect(reason, command).toContain("Lervo stopped this switch.");
      expect(reason).toContain("Do not start work on it another way.");
    }
  });

  it("resolves a push with no refspec from the upstream, and refuses a tracker's holder", async () => {
    await git(app.repository, "config", "push.default", "upstream");
    await git(app.second.worktree, "branch", `--set-upstream-to=origin/${logFormat}`);
    try {
      expect(denial(await bash(app.second, "git push"))).toContain(`Branch \`${logFormat}\``);
      expect(denial(await bash(app.second, "git push origin"))).toContain("Log format");
      // The second conversation now tracks the first's branch, so it holds it against the first.
      const reason = denial(await bash(app.first, "git push"));
      expect(reason).toContain('"Retry budget"');
      expect(reason).toContain("which tracks it");
    } finally {
      await git(app.second.worktree, "branch", "--unset-upstream");
      await git(app.repository, "config", "--unset", "push.default");
    }
  });
});

describe("what holds nothing", () => {
  it("lets a conversation push its own branch", async () => {
    expect(await bash(app.first, `git push origin HEAD:${logFormat}`)).toBe("{}\n");
    expect(await bash(app.first, "git push")).toBe("{}\n");
  });

  it("is no branch claim on the base branch", async () => {
    expect(await bash(app.second, "git push origin HEAD:main")).toBe("{}\n");
    expect(await bash(app.second, "git switch --detach origin/main")).toBe("{}\n");
  });

  it("claims nothing for an unrelated git command", async () => {
    expect(await bash(app.second, "git status")).toBe("{}\n");
    expect(await bash(app.second, "git log --oneline -3")).toBe("{}\n");
  });

  it("refuses a push whose branch it cannot read, and says how to name it", async () => {
    const reason = denial(await bash(app.second, 'git push origin "$BRANCH"'));
    expect(reason).toContain("cannot tell which branch");
    expect(reason).toContain("git push origin HEAD:<branch>");
    expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({ code: "branch_unresolved" });
  });
});

describe("a push that would drop commits", () => {
  it("refuses the holder's own force push of commits another conversation pushed", async () => {
    // As on 2026-12-01: another conversation commits onto the branch and pushes it directly.
    await writeFile(resolve(app.second.worktree, "pushed.txt"), "x\n");
    await git(app.second.worktree, "add", "pushed.txt");
    await git(app.second.worktree, "commit", "-q", "-m", "pushed from elsewhere");
    const pushed = await git(app.second.worktree, "rev-parse", "HEAD");
    await git(app.second.worktree, "push", "-q", "origin", `HEAD:${logFormat}`);

    const reason = denial(await bash(app.first, `git push --force origin HEAD:${logFormat}`));
    expect(reason).toContain("It would drop a commit");
    expect(reason).toContain(pushed.slice(0, 9));
    expect(reason).toContain('made in the conversation "Retry budget"');
    expect(reason).toContain("git pull --rebase");

    // Once the first conversation brings the commit in, its push goes ahead.
    await git(app.first.worktree, "merge", "-q", "--ff-only", `origin/${logFormat}`);
    expect(await bash(app.first, `git push --force origin HEAD:${logFormat}`)).toBe("{}\n");
  });
});

describe("a branch claim Lervo cannot decide in time", () => {
  const busy = () => Promise.reject(Object.assign(new Error("busy"), { code: "workforce_busy" }));

  it("goes ahead with a notice, records the miss, and reports at the next call", async () => {
    const answer = await bash(app.second, `git push origin HEAD:${logFormat}`, { claim: busy });
    expect(denial(answer)).toBeNull();
    expect(notice(answer)).toContain("could not check in time (workforce_busy)");
    expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({
      decision: "defer",
      code: "workforce_busy",
      state: "deferred",
      paths: [],
      branch: { name: null },
    });

    const next = await answerClaimHook(
      hookInput(app.second.sessionId, app.second.worktree, "Write", {
        file_path: resolve(app.second.worktree, "src/next.ts"),
        content: "x",
      }),
      "claude",
      app.second.worktree,
    );
    expect(denial(next)).toBeNull();
    const afterwards = notice(next);
    expect(afterwards).toContain("Lervo has now checked what went ahead unchecked.");
    expect(afterwards).toContain(`"Log format" (\`${app.first.workspaceId}\`)`);
    expect(afterwards).toContain("Mention @Arin");
    const log = ClaimLog.openExisting(claimLogPath())!;
    try {
      expect(log.uncheckedBranchesOf(app.second.sessionId)).toEqual([]);
    } finally {
      log.close();
    }
  });

  it("refuses as unverified when the call also writes a path", async () => {
    const reason = denial(
      await bash(app.second, `echo x > src/c.ts && git push origin HEAD:${logFormat}`, {
        claim: busy,
      }),
    );
    expect(reason).toContain("could not check in time");
  });

  it("blocks the first Stop once with what it finds afterwards", async () => {
    await bash(app.second, `git switch --detach origin/${logFormat}`, { claim: busy });
    const stop = () =>
      branchFindingsAtStop({
        provider: "claude",
        providerSessionId: app.second.sessionId,
        workingDirectory: app.second.worktree,
        deadline: performance.now() + 10_000,
      });
    expect(await stop()).toContain('belongs to the conversation "Log format"');
    expect(await stop()).toBeNull();
  });
});

describe("a retired conversation", () => {
  it("holds nothing", async () => {
    await retireHostedWorkspace(app.first.workspaceId, hostedWorkspaceRetireEffects());
    expect(await bash(app.second, `git push origin HEAD:${logFormat}`)).toBe("{}\n");
  });
});
