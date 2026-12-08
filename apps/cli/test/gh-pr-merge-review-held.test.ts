// ADR-0777: the provider pre-tool hook refuses `gh pr merge` while a review of the work the pull
// request carries does not approve its head, naming the reviews, and records the attempt beside
// the release holds. #1465 merged at 2427e04ac, a merge of the base made after Bora approved
// 655957752; that is the post-approval commit this test makes.
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
  type WorkVerdict,
} from "@lervo/repository-knowledge";
import { moveWork } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { readGhPrMergeReleaseHeld } from "../src/gh-pr-merge-release-held.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository } from "./knowledge-delivery-fixture.js";

const execute = promisify(execFile);
const now = new Date("2026-12-08T05:00:00.000Z");
const conversation = `wsp_${"1".repeat(24)}`;
const agent = (letter: string): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${letter.repeat(24)}`,
  workspaceId: conversation,
});
const [yuna, noel, bora] = [agent("a"), agent("b"), agent("c")];
const [WORK, REVIEW, AGAIN, LANDED, LANDED_REVIEW] = ["1", "2", "3", "4", "5"].map(
  (digit) => `pli_${digit.repeat(24)}`,
) as [string, string, string, string, string];

async function move(root: string, decide: (ledger: WorkLedger) => WorkMove): Promise<void> {
  const storage = await openProjectStorage(root);
  try {
    const made = moveWork(storage, decide, { now: now.toISOString() });
    if (!made.ok) throw new Error(made.code);
  } finally {
    await storage.close();
  }
}

async function assignToNoel(root: string, itemId: string): Promise<void> {
  await move(root, (ledger) =>
    assignWork(ledger, {
      itemId,
      by: yuna,
      to: noel,
      parentId: null,
      title: `work ${itemId}`,
      doneWhen: "it is merged",
      after: [],
      now: now.toISOString(),
    }),
  );
}

/** Bora reviews Noel's work `reviews` and gives `verdict` on `commit`, on the review `itemId`. */
async function review(
  root: string,
  itemId: string,
  commit: string,
  verdict: WorkVerdict = "approve",
  reviews = WORK,
) {
  await move(root, (ledger) =>
    assignWork(ledger, {
      itemId,
      by: yuna,
      to: bora,
      parentId: null,
      title: `review ${itemId}`,
      doneWhen: "a verdict",
      after: [],
      reviews,
      now: now.toISOString(),
    }),
  );
  await move(root, (ledger) =>
    finishWork(ledger, {
      itemId,
      by: bora,
      turnItemId: itemId,
      result: { commit, branch: null, verdict, messageDigest: null },
      now: now.toISOString(),
    }),
  );
}

/**
 * A checkout with Noel's work and its pull request 7: the reviewed commit, then a merge of the base
 * on top of it, which is the head. Bora approved the reviewed commit only.
 */
async function approvedBeforeTheHead() {
  const root = await repository(22);
  const remote = resolve(await mkdtemp(resolve(tmpdir(), "lervo-merge-review-")), "remote.git");
  await execute("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout.trim();
  await git("remote", "add", "origin", remote);
  await git("push", "-q", "origin", "main");
  await git("switch", "-q", "-c", "noel/fix");
  await writeFile(resolve(root, "apps/fix.ts"), "export const fix = 1;\n");
  await git("add", "apps/fix.ts");
  await git("commit", "-q", "-m", "fix: the reviewed change");
  const reviewed = await git("rev-parse", "HEAD");
  await git("switch", "-q", "main");
  await writeFile(resolve(root, "apps/base.ts"), "export const base = 1;\n");
  await git("add", "apps/base.ts");
  await git("commit", "-q", "-m", "chore: the base moves on");
  const landed = await git("rev-parse", "HEAD");
  await git("push", "-q", "origin", "main");
  await git("switch", "-q", "noel/fix");
  await git("merge", "-q", "--no-edit", "main");
  const head = await git("rev-parse", "HEAD");
  await git("push", "-q", "origin", `${head}:refs/pull/7/head`, `${reviewed}:refs/pull/8/head`);
  await assignToNoel(root, WORK);
  await review(root, REVIEW, reviewed);
  return { root, reviewed, head, landed, git };
}

async function answer(root: string, command: string) {
  const output: string[] = [];
  await answerKnowledgeHook(
    {
      event: "PreToolUse",
      providerSessionId: "session-1",
      toolName: "Bash",
      toolInput: { command },
      toolUseId: "toolu_merge",
      workingDirectory: root,
    },
    "claude",
    { cwd: root, stdout: (line) => output.push(line) },
    now,
  );
  const parsed = JSON.parse(output.join("")) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
  return {
    decision: parsed.hookSpecificOutput?.permissionDecision,
    reason: parsed.hookSpecificOutput?.permissionDecisionReason ?? "",
  };
}

describe("a merge whose head the reviews of its work do not approve (ADR-0777)", () => {
  it("is refused after a commit added since the approval, naming the review", async () => {
    const { root, reviewed, head } = await approvedBeforeTheHead();
    const refused = await answer(root, `gh pr merge 7 --merge --match-head-commit ${head}`);
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain(
      `the reviews of the work pull request #7 carries do not approve its head ${head}`,
    );
    expect(refused.reason).toContain(
      `work ${WORK}: ${bora.agentId} last approved ${reviewed}, not this commit (review ${REVIEW})`,
    );
    expect(await readGhPrMergeReleaseHeld(root, now)).toMatchObject([
      { pullRequest: 7, reason: "review_unapproved" },
    ]);
    const refs = await execute("git", ["-C", root, "for-each-ref", "refs/lervo/merge-check"]);
    expect(refs.stdout).toBe("");
  });

  it("runs once the reviewer approves the head, and for a head that is the approved commit", async () => {
    const { root, head } = await approvedBeforeTheHead();
    expect((await answer(root, "gh pr merge 8 --merge")).reason).not.toContain("ADR-0777");
    await review(root, AGAIN, head);
    expect((await answer(root, "gh pr merge 7 --merge")).reason).not.toContain("ADR-0777");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("counts only the commits the fetched base lacks, not one a stale base still shows", async () => {
    const { root, head, landed, git } = await approvedBeforeTheHead();
    await review(root, AGAIN, head);
    // Other work Bora found a problem in, which the base already holds; this checkout's copy of the
    // base predates it, so only the fetch keeps it out of the pull request's commits.
    await assignToNoel(root, LANDED);
    await review(root, LANDED_REVIEW, landed, "problem", LANDED);
    await git("update-ref", "refs/remotes/origin/main", `${landed}~1`);
    expect((await answer(root, "gh pr merge 7 --merge")).reason).not.toContain("ADR-0777");
  });

  it("is refused, and says so, when it cannot read the head", async () => {
    const { root } = await approvedBeforeTheHead();
    await execute("git", ["-C", root, "remote", "set-url", "origin", resolve(root, "gone.git")]);
    const refused = await answer(root, "gh pr merge 7 --merge");
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain("it could not read whether the reviews");
    expect(await readGhPrMergeReleaseHeld(root, now)).toMatchObject([
      { pullRequest: 7, reason: "review_unreadable" },
    ]);
  });

  it("holds nothing in a checkout that keeps no Lervo store", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-merge-review-plain-"));
    try {
      await execute("git", ["init", "-q", "-b", "main", root]);
      const allowed = await answer(root, "gh pr merge 7 --merge");
      expect(allowed.reason).not.toContain("ADR-0777");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
