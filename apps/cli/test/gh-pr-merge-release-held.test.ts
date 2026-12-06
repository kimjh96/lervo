// ADR-0712, decision 5: between a release merge and its tag, an agent's `gh pr merge` into the
// checkout's repository is refused by the provider pre-tool hook, for Claude and Codex, and
// recorded as `gh_pr_merge_release_held`. A repository without the release workflows holds nothing.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { sha256 } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { mergeRefusal } from "../src/checkout-merge-hold.js";
import { ghPrMergeReleaseHeldAttentionItems } from "../src/gh-pr-merge-release-held-attention.js";
import {
  checkoutMerges,
  GH_PR_MERGE_RELEASE_HELD,
  MAXIMUM_ATTEMPTS,
  readGhPrMergeReleaseHeld,
  recordGhPrMergeReleaseHeld,
  repositorySlug,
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
async function releaseInFlight(): Promise<{ root: string; remote: string }> {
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
  // Pull requests 5 and 1098 exist, as GitHub keeps their heads; the hook reads them (ADR-0725).
  await git("push", "-q", "origin", "HEAD~1:refs/pull/1098/head", "HEAD~1:refs/pull/5/head");
  await git("fetch", "-q", "origin");
  return { root, remote };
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
      const { root } = await releaseInFlight();
      const refused = await answer(root, provider, "gh pr merge 1098 --merge");
      expect(refused.hookSpecificOutput?.permissionDecision).toBe("deny");
      expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain(
        "a CLI release merged into the base and has no tag yet",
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

  it("fetches the base first, so a release merged after the last fetch is seen", async () => {
    const { root, remote } = await releaseInFlight();
    // The checkout last fetched before the release tag; the tag lands, then a new preparation
    // merges from another clone, all after that fetch.
    await execute("git", ["-C", root, "tag", "-a", "v0.2.0", "-m", "Release", "origin/main"]);
    await execute("git", ["-C", root, "push", "-q", "origin", "v0.2.0"]);
    const other = resolve(await mkdtemp(resolve(tmpdir(), "lervo-merge-held-")), "clone");
    await execute("git", ["clone", "-q", remote, other]);
    await writeFile(resolve(other, "apps/release.txt"), "0.3.0\n");
    await execute("git", ["-C", other, "commit", "-q", "-am", "chore(cli): prepare release"], {
      env: { ...process.env, ...bot },
    });
    await execute("git", ["-C", other, "push", "-q", "origin", "HEAD:main"]);
    const refused = await answer(root, "claude", "gh pr merge 1098 --merge");
    expect(refused.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect((await readGhPrMergeReleaseHeld(root, now))[0]?.reason).toBe("release_in_flight");
  });

  it("refuses as unreadable when the base cannot be fetched", async () => {
    const { root } = await releaseInFlight();
    await execute("git", ["-C", root, "remote", "set-url", "origin", resolve(root, "gone.git")]);
    const refused = await answer(root, "claude", "gh pr merge 1098 --merge");
    expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain("Git could not tell");
    expect((await readGhPrMergeReleaseHeld(root, now))[0]?.reason).toBe("release_unreadable");
  });

  it("lets every merge run in a repository without the release workflows", async () => {
    const root = await repository();
    const allowed = await answer(root, "claude", "gh pr merge 1098 --merge");
    // The knowledge gate may still hold an unacknowledged merge; the release refusal does not.
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("refuses a --repo of the checkout's own repository and lets another repository run", async () => {
    const { root, remote } = await releaseInFlight();
    const own = repositorySlug(remote)!;
    for (const command of [
      `gh pr merge 5 --repo ${own} --merge`,
      `gh pr merge 5 -R ${own.toUpperCase()}`,
      `gh pr merge --repo=github.com/${own} 5`,
    ]) {
      const refused = await answer(root, "claude", command);
      expect(refused.hookSpecificOutput?.permissionDecision, command).toBe("deny");
    }
    const allowed = await answer(root, "claude", "gh pr merge 5 --repo other/repo --merge");
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
  });

  it("lets every merge run once the release carries its tag", async () => {
    const { root } = await releaseInFlight();
    await execute("git", ["-C", root, "tag", "-a", "v0.2.0", "-m", "Release", "origin/main"]);
    await execute("git", ["-C", root, "push", "-q", "origin", "v0.2.0"]);
    const allowed = await answer(root, "claude", "gh pr merge 1098 --merge");
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("fetches the release tags first, so a release tagged after the last fetch is seen", async () => {
    const { root, remote } = await releaseInFlight();
    // The release is tagged from another clone after this checkout's last fetch.
    const other = resolve(await mkdtemp(resolve(tmpdir(), "lervo-merge-held-")), "clone");
    await execute("git", ["clone", "-q", remote, other]);
    await execute("git", ["-C", other, "tag", "-a", "v0.2.0", "-m", "Release", "HEAD"], {
      env: { ...process.env, ...bot },
    });
    await execute("git", ["-C", other, "push", "-q", "origin", "v0.2.0"]);
    const allowed = await answer(root, "claude", "gh pr merge 1098 --merge");
    expect(allowed.hookSpecificOutput?.permissionDecisionReason ?? "").not.toContain("CLI release");
    expect(await readGhPrMergeReleaseHeld(root, now)).toEqual([]);
  });

  it("refuses even when the record cannot be written, and says so", async () => {
    const { root } = await releaseInFlight();
    // A directory where the record goes: the atomic rename onto it fails.
    await mkdir(resolve(root, GH_PR_MERGE_RELEASE_HELD), { recursive: true });
    const refused = await answer(root, "claude", "gh pr merge --merge");
    expect(refused.hookSpecificOutput?.permissionDecision).toBe("deny");
    expect(refused.hookSpecificOutput?.permissionDecisionReason).toContain(
      "Lervo could not record this attempt",
    );
  });

  it("refuses every merge while the release is untagged or unreadable, and reads repositories", async () => {
    expect(mergeRefusal([merge(41)], "release_in_flight")).toEqual({
      reason: "release_in_flight",
      pullRequest: 41,
    });
    expect(mergeRefusal([merge()], "release_unreadable")).toEqual({
      reason: "release_unreadable",
      pullRequest: null,
    });
    expect(mergeRefusal([merge(7)], "clear")).toBeNull();
    expect(mergeRefusal([], "release_in_flight")).toBeNull();
    for (const written of [
      "kimjh96/lervo",
      "github.com/kimjh96/lervo",
      "https://github.com/kimjh96/lervo.git",
      "git@github.com:KimJH96/lervo.git",
    ])
      expect(repositorySlug(written), written).toBe("kimjh96/lervo");
    expect(repositorySlug("lervo")).toBeNull();
    const root = await repository();
    // Without an origin to compare with, a --repo merge stays in the checkout's merges.
    expect(
      await checkoutMerges(
        [
          { ...merge(1), repository: "o/r" },
          { kind: "action", action: "push" },
        ],
        root,
      ),
    ).toEqual([{ ...merge(1), repository: "o/r" }]);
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
