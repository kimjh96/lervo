// Branch claims through the claim hook (Lervo ADE coordination, "Branch claims"): two live
// conversations of one registered repository, each with its branch pushed to a bare remote.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { branchFindingsAtStop } from "../src/branch-claim-recheck.js";
import { ClaimLog, claimLogPath } from "../src/claim-log.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  recordHostedLaunch,
} from "../src/hosted-launch-records.js";
import { retireHostedWorkspace } from "../src/hosted-workspace-retire.js";
import { hostedWorkspaceRetireEffects } from "../src/hosted-workspace-retire-effects.js";
import { parseTerminalHookIngress } from "../src/terminal-hook-input.js";
import { answerClaimHook } from "../src/write-claims.js";
import {
  claimFixture,
  git,
  leaveUnreadableRemovedWorkspace,
  type ClaimFixture,
} from "./conversation-claim-fixture.js";
import { sessionLabel } from "../src/session-label.js";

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
  if (answer === "") return null;
  const output = JSON.parse(answer) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
  return output.hookSpecificOutput?.permissionDecision === "deny"
    ? output.hookSpecificOutput.permissionDecisionReason!
    : null;
}

function notice(answer: string): string | null {
  if (answer === "") return null;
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
      `git push origin HEAD:heads/${logFormat}`,
      `git push --force origin HEAD:${logFormat}`,
      `git push origin +HEAD:${logFormat}`,
      `git push --force-with-lease origin HEAD:${logFormat}`,
      `git push origin --delete ${logFormat}`,
      `git push origin --delete heads/${logFormat}`,
      `git push origin :heads/${logFormat}`,
    ]) {
      const reason = denial(await bash(app.second, command));
      expect(reason, command).toContain("Lervo stopped this push.");
      expect(reason).toContain(`Branch \`${logFormat}\` on \`origin\``);
      expect(reason).toContain(`"Log format" (\`${app.first.workspaceId}\`)`);
      // The holder's session, by its Lervo session label, never by the provider's session ID.
      expect(reason).toContain(`in session \`${sessionLabel("claude", app.first.sessionId)}\``);
      expect(reason).not.toContain(app.first.sessionId);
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

  it("is found without opening a removed workspace's record", async () => {
    const takeAway = await leaveUnreadableRemovedWorkspace(app.repository);
    try {
      const reason = denial(await bash(app.second, `git push origin HEAD:${logFormat}`));
      expect(reason).toContain(`"Log format" (\`${app.first.workspaceId}\`)`);
    } finally {
      await takeAway();
    }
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

  it("resolves a push with no refspec from the upstream, and lets one of two conversations push", async () => {
    await git(app.repository, "config", "push.default", "upstream");
    await git(app.second.worktree, "branch", `--set-upstream-to=origin/${logFormat}`);
    try {
      // The second conversation only tracks the first's branch: it is refused and told why.
      const refused = denial(await bash(app.second, "git push"));
      expect(refused).toContain(`Branch \`${logFormat}\``);
      expect(refused).toContain(`"Log format" (\`${app.first.workspaceId}\`)`);
      expect(refused).toContain("has it checked out in");
      expect(denial(await bash(app.second, "git push origin"))).toContain("Log format");
      // The first has the branch checked out under its own name, so a tracker does not hold it.
      expect(await bash(app.first, "git push")).toBe("");
      expect(await bash(app.first, `git push origin HEAD:${logFormat}`)).toBe("");
    } finally {
      await git(app.second.worktree, "branch", "--unset-upstream");
      await git(app.repository, "config", "--unset", "push.default");
    }
  });
});

describe("a holder that is a member's seat in a room", () => {
  /** The room the first conversation's lead takes part in, through a member seat. */
  const room = `wsp_${"a".repeat(24)}`;

  /** Runs `check` while the first conversation's newest launch record is a seat in `room`. */
  async function asRoomSeat(check: () => Promise<void>): Promise<void> {
    const path = hostedLaunchRecordsPath();
    const own = (await latestHostedLaunch(path, app.first.workspaceId))!;
    await recordHostedLaunch(path, { ...own, room });
    try {
      await check();
    } finally {
      await recordHostedLaunch(path, own);
    }
  }

  it("names the room, which work records address, not the seat's workspace", async () => {
    await asRoomSeat(async () => {
      const reason = denial(await bash(app.second, `git push origin HEAD:${logFormat}`))!;
      expect(reason).toContain(`another conversation (\`${room}\`)`);
      expect(reason).not.toContain(app.first.workspaceId);
      expect(reason).toContain(`in session \`${sessionLabel("claude", app.first.sessionId)}\``);
      expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({
        code: "branch_held",
        holder: { agentId: app.first.leadAgentId, workspaceId: room },
      });
    });
  });

  it("names the room when it checks a deferred claim afterwards", async () => {
    await asRoomSeat(async () => {
      const busy = () =>
        Promise.reject(Object.assign(new Error("busy"), { code: "workforce_busy" }));
      await bash(app.second, `git push origin HEAD:${logFormat}`, { claim: busy });
      const next = await answerClaimHook(
        hookInput(app.second.sessionId, app.second.worktree, "Write", {
          file_path: resolve(app.second.worktree, "src/next.ts"),
          content: "x",
        }),
        "claude",
        app.second.worktree,
      );
      const afterwards = notice(next)!;
      expect(afterwards).toContain(`another conversation (\`${room}\`)`);
      expect(afterwards).not.toContain(app.first.workspaceId);
    });
  });
});

describe("what holds nothing", () => {
  it("lets a conversation push its own branch", async () => {
    expect(await bash(app.first, `git push origin HEAD:${logFormat}`)).toBe("");
    expect(await bash(app.first, "git push")).toBe("");
  });

  it("is no branch claim on the base branch", async () => {
    expect(await bash(app.second, "git push origin HEAD:main")).toBe("");
    expect(await bash(app.second, "git switch --detach origin/main")).toBe("");
  });

  it("claims nothing for an unrelated git command", async () => {
    expect(await bash(app.second, "git status")).toBe("");
    expect(await bash(app.second, "git log --oneline -3")).toBe("");
  });

  it("refuses a push whose branch it cannot read, and says how to name it", async () => {
    const reason = denial(await bash(app.second, 'git push origin "$BRANCH"'));
    expect(reason).toContain("cannot tell which branch");
    expect(reason).toContain("git push origin HEAD:<branch>");
    expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({ code: "branch_unresolved" });
  });

  it("refuses a push from a folder it cannot read, but not a detach, which writes no branch", async () => {
    const commit = await git(app.second.worktree, "rev-parse", "HEAD");
    const reason = denial(await bash(app.second, `cd ~/other && git push origin HEAD:mine`));
    expect(reason).toContain("git -C /path push");
    for (const start of [commit, "main", `origin/${logFormat}`])
      expect(
        denial(await bash(app.second, `cd ~/other && git checkout -q --detach ${start}`)),
        start,
      ).toBeNull();
  });

  it("allows a detach onto a start point it cannot read, and still judges a push from it", async () => {
    const detach = 'for c in a b; do git checkout -q --detach "$c"; done';
    expect(await bash(app.second, detach)).toBe("");
    const push = `if git switch --detach "$S"; then git push origin HEAD:${logFormat}; fi`;
    expect(denial(await bash(app.second, push))).toContain(logFormat);
  });

  it("refuses a push from a worktree the same command makes", async () => {
    const made = resolve(app.root, "made-by-the-command");
    for (const push of [
      `git push -f origin HEAD:${logFormat}`,
      "git push",
      "git push origin HEAD",
    ]) {
      const command = `git worktree add ${made} ${logFormat} && cd ${made} && ${push}`;
      expect(denial(await bash(app.second, command)), push).toContain("in its own command first");
      expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({ code: "branch_unresolved" });
    }
  });

  it("refuses a push that follows a switch before the last one", async () => {
    for (const command of ["git checkout @{-2} && git push", "git switch @{-2} && git push"])
      expect(denial(await bash(app.second, command)), command).toContain(
        "cannot tell which branch",
      );
  });

  it("refuses a push after a cd it cannot read behind a bracket", async () => {
    for (const command of [
      "({ cd ~/o; git push origin HEAD:mine; })",
      "(if cd ~/o; then git push origin HEAD:mine; fi)",
    ])
      expect(denial(await bash(app.second, command)), command).toContain("git -C /path push");
  });
});

describe("a push after a switch in the same command", () => {
  const theirs = "pr-branch";
  /** A branch no other conversation holds, with a commit neither worktree's HEAD had. */
  const free = "free-branch";
  let own: string;

  beforeAll(async () => {
    const { worktree } = app.second;
    own = await git(worktree, "symbolic-ref", "--short", "HEAD");
    // The first conversation tracks `pr-branch` under its own local name.
    await git(app.first.worktree, "push", "-q", "-u", "origin", `HEAD:refs/heads/${theirs}`);
    const tree = await git(worktree, "rev-parse", "HEAD^{tree}");
    const commit = await git(worktree, "commit-tree", "-p", "HEAD", "-m", "free", tree);
    await git(worktree, "push", "-q", "origin", `${commit}:refs/heads/${free}`);
  });

  afterAll(async () => {
    await git(app.first.worktree, "branch", "-q", `--set-upstream-to=origin/${logFormat}`);
  });

  it("refuses a push by name of a held branch the same command makes", async () => {
    for (const command of [
      `git checkout -b ${theirs} origin/${theirs} && git push origin ${theirs}`,
      `git switch -c ${theirs} origin/${theirs} && git push -u origin ${theirs}`,
      `git checkout ${theirs} && git push origin ${theirs}`,
      `git branch ${theirs} origin/${theirs} && git push origin ${theirs}`,
      `git fetch origin ${theirs}:${theirs} && git push origin ${theirs}`,
    ])
      expect(denial(await bash(app.second, command)), command).toContain(theirs);
  });

  it("allows a push by name of a new branch or tag the same command makes", async () => {
    for (const command of [
      "git checkout -b brand-new && git push -u origin brand-new",
      "git tag v9 && git push origin v9",
    ])
      expect(denial(await bash(app.second, command)), command).toBeNull();
  });

  it("refuses it when another conversation holds the branch it moved to", async () => {
    for (const command of [
      `git checkout ${theirs} && git push`,
      `git checkout ${theirs} && git push origin HEAD`,
      `git switch ${theirs} && git commit --allow-empty -m x && git push origin @`,
      `git checkout -t origin/${theirs} && git push`,
      `git checkout -b ${theirs} && git push`,
      `(git checkout ${theirs}); git push`,
      `git checkout ${theirs} && git checkout ${own} && git checkout - && git push`,
      `git checkout ${theirs} && git checkout README.md && git push`,
    ])
      expect(denial(await bash(app.second, command)), command).toContain(`Branch \`${theirs}\``);
  });

  it("refuses it when Lervo cannot read which branch it moved to, and says how to name it", async () => {
    for (const command of [
      `b=${theirs}; git checkout -q "$b" && git push`,
      `b=${theirs}; git checkout -q "$b" && git push origin HEAD`,
      `for b in ${theirs}; do git checkout -q "$b" && git push origin HEAD; done`,
      `git -C "$D" checkout ${own}; git push`,
    ]) {
      const reason = denial(await bash(app.second, command));
      expect(reason, command).toContain("an earlier switch to a branch it cannot read");
      expect(reason).toContain("git push origin HEAD:<branch>");
    }
    const named = `git checkout -q "$b" && git push origin HEAD:${theirs}`;
    expect(denial(await bash(app.second, named))).toContain(`Branch \`${theirs}\``);
  });

  it("allows it on a free branch, back on its own, detached, or after a switch elsewhere", async () => {
    for (const command of [
      `git checkout ${free} && git push`,
      `git switch ${free} && git push origin HEAD`,
      `git checkout -b brand-new && git push -u origin HEAD`,
      `git checkout "$b"; git checkout ${own} && git push`,
      `git checkout main && git checkout - && git push`,
      `git checkout "$b" && git push origin HEAD:${own}`,
      `git switch --detach "$S" && git push`,
      `git checkout "$S" -- README.md && git push`,
      `git -C ${app.first.worktree} checkout ${theirs}; git push`,
    ])
      expect(await bash(app.second, command), command).toBe("");
  });

  it("refuses it after `-` returns to a branch an earlier command left", async () => {
    const { worktree } = app.second;
    await git(worktree, "switch", "-q", "-c", theirs);
    await git(worktree, "switch", "-q", own);
    try {
      expect(denial(await bash(app.second, "git checkout - && git push"))).toContain(
        `Branch \`${theirs}\``,
      );
    } finally {
      await git(worktree, "branch", "-q", "-D", theirs);
    }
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
    expect(await bash(app.first, `git push --force origin HEAD:${logFormat}`)).toBe("");
  });
});

describe("a branch claim Lervo cannot decide in time", () => {
  const busy = () => Promise.reject(Object.assign(new Error("busy"), { code: "workforce_busy" }));

  it("adds what to do to the notice when the failure says a retry cannot succeed", async () => {
    const remedy = "Remove /home/scheduler.lock and try again.";
    const claim = () =>
      Promise.reject(Object.assign(new Error(remedy), { code: "workforce_lock_left", remedy }));
    const answer = await bash(app.second, `git push origin HEAD:${logFormat}`, { claim });
    expect(notice(answer)).toMatch(/\(workforce_lock_left\).* Remove \/home\/scheduler\.lock/su);
  });

  it("goes ahead with a notice, records the miss, and reports at the next call", async () => {
    const answer = await bash(app.second, `git push origin HEAD:${logFormat}`, { claim: busy });
    expect(denial(answer)).toBeNull();
    expect(notice(answer)).toContain("could not check in time (workforce_busy)");
    expect(entriesOf(app.second.sessionId).at(-1)).toMatchObject({
      decision: "defer",
      code: "workforce_busy",
      state: "deferred",
      paths: [],
      branch: { remote: "origin", name: logFormat },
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

describe("checking a deferred branch claim afterwards", () => {
  const busy = () => Promise.reject(Object.assign(new Error("busy"), { code: "workforce_busy" }));

  /** The notice the conversation's next claim hook carries, from a write of `file`. */
  async function nextNotice(conversation: Conversation, file: string): Promise<string | null> {
    const answer = await answerClaimHook(
      hookInput(conversation.sessionId, conversation.worktree, "Write", {
        file_path: resolve(conversation.worktree, file),
        content: "x",
      }),
      "claude",
      conversation.worktree,
    );
    expect(denial(answer)).toBeNull();
    return notice(answer);
  }

  async function commitIn(conversation: Conversation, file: string): Promise<string> {
    await writeFile(resolve(conversation.worktree, file), `${file}\n`);
    await git(conversation.worktree, "add", file);
    await git(conversation.worktree, "commit", "-q", "-m", file);
    return git(conversation.worktree, "rev-parse", "HEAD");
  }

  it("judges the branch recorded before the call, not the worktree's branch now", async () => {
    await git(app.second.worktree, "fetch", "-q", "origin");
    await git(app.second.worktree, "reset", "-q", "--hard", `origin/${logFormat}`);
    await commitIn(app.second, "recorded.txt");
    await git(app.repository, "config", "push.default", "upstream");
    await git(app.second.worktree, "branch", `--set-upstream-to=origin/${logFormat}`);
    try {
      await bash(app.second, "git push", { claim: busy });
      await git(app.second.worktree, "push", "-q");
    } finally {
      await git(app.second.worktree, "branch", "--unset-upstream");
      await git(app.repository, "config", "--unset", "push.default");
    }
    // The worktree no longer pushes to the first conversation's branch; the recorded claim does.
    const afterwards = await nextNotice(app.second, "src/recorded.ts");
    expect(afterwards).toContain(
      `wrote branch \`${logFormat}\` on \`origin\`, which belongs to the conversation "Log format"`,
    );
    expect(afterwards).not.toContain("dropped");
  });

  it("finds commits a deferred force push dropped, even after a later push", async () => {
    await git(app.second.worktree, "fetch", "-q", "origin");
    await git(app.second.worktree, "merge", "-q", "--no-edit", `origin/${logFormat}`);
    const theirs = await commitIn(app.second, "theirs.txt");
    await git(app.second.worktree, "push", "-q", "origin", `HEAD:${logFormat}`);
    // The first conversation's force push goes ahead unchecked and drops that commit.
    await bash(app.first, `git push --force origin HEAD:${logFormat}`, { claim: busy });
    await git(app.first.worktree, "push", "-q", "--force", "origin", `HEAD:${logFormat}`);
    await commitIn(app.first, "later.txt");
    await git(app.first.worktree, "push", "-q", "origin", `HEAD:${logFormat}`);
    const afterwards = await nextNotice(app.first, "src/after-force.ts");
    expect(afterwards).toContain(`\`HEAD:${logFormat}\` dropped`);
    expect(afterwards).toContain(`\`${theirs.slice(0, 9)}\``);
    expect(afterwards).toContain(`from \`origin/${logFormat}\``);
    expect(afterwards).toContain('made in the conversation "Retry budget"');
  });

  it("keeps a deferred push unchecked when the earliest push after it is another one", async () => {
    await commitIn(app.first, "unpushed.txt");
    await bash(app.first, `git push origin HEAD:${logFormat}`, { claim: busy });
    // The first conversation's push never lands; the second pushes a fast-forward meanwhile.
    await git(app.second.worktree, "fetch", "-q", "origin");
    await git(app.second.worktree, "reset", "-q", "--hard", `origin/${logFormat}`);
    await commitIn(app.second, "fast-forward.txt");
    await git(app.second.worktree, "push", "-q", "origin", `HEAD:${logFormat}`);
    expect(await nextNotice(app.first, "src/never-landed.ts")).toContain(
      `Lervo could not check \`HEAD:${logFormat}\` (push_unmatched)`,
    );
  });

  it("settles a deferred push to a branch Git says does not exist", async () => {
    await bash(app.second, "git push origin HEAD:lervo/never-pushed", { claim: busy });
    expect(await nextNotice(app.second, "src/never-pushed.ts")).toContain(
      "Lervo has now checked the branch command that went ahead unchecked",
    );
  });

  it("keeps an entry it could not check, with the cause, and never resolves it", async () => {
    const log = await ClaimLog.open(claimLogPath());
    try {
      log.record({
        workspaceId: app.second.workspaceId,
        sessionId: app.second.sessionId,
        toolUseId: "toolu_gone",
        decision: "defer",
        code: "workforce_busy",
        paths: [],
        holder: null,
        branch: {
          target: {
            operation: "push",
            directory: resolve(app.root, "gone"),
            remote: "origin",
            source: "HEAD",
            destination: "lervo/elsewhere",
            resolvable: true,
            operand: "HEAD:lervo/elsewhere",
          },
          remote: "origin",
          name: "lervo/elsewhere",
          trackingBefore: "0".repeat(40),
        },
      });
    } finally {
      log.close();
    }
    const afterwards = await nextNotice(app.second, "src/kept.ts");
    expect(afterwards).toContain("Lervo could not check `HEAD:lervo/elsewhere`");
    expect(afterwards).toContain("It checks again at your next tool call");
    // Later tries check it again without naming it every time.
    expect(await nextNotice(app.second, "src/kept-again.ts")).toBeNull();
    const reopened = ClaimLog.openExisting(claimLogPath())!;
    try {
      expect(reopened.uncheckedBranchesOf(app.second.sessionId)).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });
});

describe("a retired conversation", () => {
  it("holds nothing", async () => {
    await retireHostedWorkspace(app.first.workspaceId, hostedWorkspaceRetireEffects());
    expect(await bash(app.second, `git push origin HEAD:${logFormat}`)).toBe("");
  });
});
