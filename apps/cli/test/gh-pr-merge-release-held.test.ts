// ADR-0712, decision 5: while a CLI release is in flight, an agent's `gh pr merge` that does not
// name a release pull request is refused by the provider pre-tool hook, for Claude and Codex, and
// recorded as `gh_pr_merge_release_held`. A repository without the release workflows holds nothing.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { ghPrMergeReleaseHeldAttentionItems } from "../src/gh-pr-merge-release-held-attention.js";
import {
  checkoutMerges,
  GH_PR_MERGE_RELEASE_HELD,
  MAXIMUM_ATTEMPTS,
  mergeRefusal,
  readGhPrMergeReleaseHeld,
  recordGhPrMergeReleaseHeld,
} from "../src/gh-pr-merge-release-held.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository } from "./knowledge-delivery-fixture.js";

const execute = promisify(execFile);
const agentId = `agt_${"d".repeat(24)}`;
const now = new Date("2026-12-04T09:00:00.000Z");
const bot = {
  GIT_AUTHOR_NAME: "lervo-release[bot]",
  GIT_AUTHOR_EMAIL: "lervo-release[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: "lervo-release[bot]",
  GIT_COMMITTER_EMAIL: "lervo-release[bot]@users.noreply.github.com",
};

/**
 * A fixture checkout whose fetched `origin/main` carries the release workflows and a preparation
 * commit no tag contains: a release merged but not yet tagged, read from Git alone.
 */
async function releaseInFlight(): Promise<string> {
  const root = await repository();
  const remote = resolve(await mkdtemp(resolve(tmpdir(), "lervo-merge-held-")), "remote.git");
  await execute("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args], {
      env: { ...process.env },
    });
  await mkdir(resolve(root, ".github/workflows"), { recursive: true });
  await writeFile(resolve(root, ".github/workflows/release-preparation.yml"), "name: CLI\n");
  await git("add", ".github");
  await git("commit", "-q", "-m", "ci: release tooling");
  await writeFile(resolve(root, "apps/release.txt"), "0.2.0\n");
  await git("add", "apps/release.txt");
  await execute("git", ["-C", root, "commit", "-q", "-m", "chore(cli): prepare release"], {
    env: { ...process.env, ...bot },
  });
  await git("remote", "add", "origin", remote);
  await git("push", "-q", "origin", "main");
  await git("fetch", "-q", "origin");
  return root;
}

async function answer(root: string, provider: "claude" | "codex", command: string) {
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
    provider,
    { cwd: root, stdout: (line) => output.push(line) },
    now,
  );
  return JSON.parse(output.join("")) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
}

const merge = (pullRequest?: number) => ({
  kind: "action" as const,
  action: "merge" as const,
  ...(pullRequest === undefined ? {} : { pullRequest }),
});

describe("a merge while a CLI release is in flight (ADR-0712)", () => {
  it.each(["claude", "codex"] as const)(
    "is refused in a %s session and recorded",
    async (provider) => {
      const root = await releaseInFlight();
      const refused = await answer(root, provider, "gh pr merge 1098 --merge");
      expect(refused.hookSpecificOutput?.permissionDecision).toBe("deny");
      expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain(
        "a CLI release is in flight",
      );
      const [attempt] = await readGhPrMergeReleaseHeld(root, now);
      expect(attempt).toEqual({
        at: now.toISOString(),
        provider,
        sessionDigest: sha256("session-1"),
        agentId: null,
        pullRequest: 1098,
        reason: "release_in_flight",
      });
    },
  );

  it("lets every merge run in a repository without the release workflows", async () => {
    const root = await repository();
    const allowed = await answer(root, "claude", "gh pr merge 1098 --merge");
    // The knowledge gate may still hold an unacknowledged merge; the release refusal does not.
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("lets a merge into another repository run", async () => {
    const root = await releaseInFlight();
    const allowed = await answer(root, "claude", "gh pr merge 5 --repo other/repo --merge");
    // The knowledge gate may still hold an unacknowledged merge; the release refusal does not.
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("refuses even when the record cannot be written, and says so", async () => {
    const root = await releaseInFlight();
    // A directory where the record goes: the atomic rename onto it fails.
    await mkdir(resolve(root, GH_PR_MERGE_RELEASE_HELD), { recursive: true });
    const refused = await answer(root, "claude", "gh pr merge --merge");
    expect(refused.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Lervo could not record this attempt",
    );
  });

  it("lets only a merge that names a release pull request run while one is open", () => {
    const open = { hold: "release_in_flight" as const, releasePullRequests: [41, 52] };
    expect(mergeRefusal([merge(41)], open)).toBeNull();
    expect(mergeRefusal([merge(41), merge(52)], open)).toBeNull();
    expect(mergeRefusal([merge(41), merge(7)], open)).toEqual({
      reason: "release_in_flight",
      pullRequest: 7,
    });
    // The current branch's pull request is not known to be the release's.
    expect(mergeRefusal([merge()], open)).toEqual({
      reason: "release_in_flight",
      pullRequest: null,
    });
    expect(mergeRefusal([merge(7)], { hold: "clear", releasePullRequests: [] })).toBeNull();
    // A signal that could not be read refuses every merge, a release pull request's too.
    expect(
      mergeRefusal([merge(41)], { hold: "release_unreadable", releasePullRequests: [] }),
    ).toEqual({ reason: "release_unreadable", pullRequest: 41 });
    expect(mergeRefusal([], open)).toBeNull();
    expect(
      checkoutMerges([
        merge(1),
        { kind: "action", action: "merge", pullRequest: 2, otherRepository: true },
        { kind: "action", action: "push" },
      ]),
    ).toEqual([merge(1)]);
  });

  it("keeps the newest attempts of the last day, and shows them as one attention item", async () => {
    const root = await repository();
    const entry = (at: string, agent: string | null, unreadable = false) => ({
      at,
      provider: "claude" as const,
      sessionDigest: sha256("s"),
      agentId: agent,
      pullRequest: unreadable ? null : 7,
      reason: unreadable ? ("release_unreadable" as const) : ("release_in_flight" as const),
    });
    await recordGhPrMergeReleaseHeld(root, entry("2026-12-03T08:00:00.000Z", agentId));
    for (let minute = 0; minute < MAXIMUM_ATTEMPTS + 2; minute += 1)
      await recordGhPrMergeReleaseHeld(
        root,
        entry(
          `2026-12-04T08:${String(minute).padStart(2, "0")}:00.000Z`,
          minute % 2 === 0 ? agentId : null,
          minute === MAXIMUM_ATTEMPTS + 1,
        ),
      );
    const attempts = await readGhPrMergeReleaseHeld(root, now);
    expect(attempts).toHaveLength(MAXIMUM_ATTEMPTS);
    expect(attempts[0]!.at).toBe("2026-12-04T08:02:00.000Z");
    const [item] = ghPrMergeReleaseHeldAttentionItems(attempts);
    expect(item).toMatchObject({
      kind: "gh_pr_merge_release_held",
      state: "observed",
      count: MAXIMUM_ATTEMPTS,
      unreadable: 1,
      firstAt: "2026-12-04T08:02:00.000Z",
      since: "2026-12-04T08:33:00.000Z",
      agentIds: [agentId],
      unattributed: MAXIMUM_ATTEMPTS / 2,
      requiresUserAction: false,
      blocking: false,
    });
    expect(await readGhPrMergeReleaseHeld(root, new Date("2026-12-05T09:00:00.000Z"))).toEqual([]);
    expect(ghPrMergeReleaseHeldAttentionItems([])).toEqual([]);
  });
});
