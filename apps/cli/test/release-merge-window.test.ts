// ADR-0725, decision 3: an agent's merge of a release pull request runs only when its head contains
// the base. Refusing one behind the base opens a release merge window that holds every other merge
// until the release's preparation is on the base or the window ends. A `gh api` merge is a merge.
// ADR-0767: a CLI release whose head its tag already names merges behind the base and opens none.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { readGhPrMergeReleaseHeld } from "../src/gh-pr-merge-release-held.js";
import {
  openReleaseMergeWindow,
  readReleaseMergeWindows,
  RELEASE_MERGE_WINDOW,
} from "../src/release-merge-window.js";
import { answerKnowledgeHook } from "../src/terminal-knowledge-hooks.js";
import { repository } from "./knowledge-delivery-fixture.js";

const execute = promisify(execFile);
const now = new Date("2026-12-05T10:00:00.000Z");
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
const bot = {
  GIT_AUTHOR_NAME: "lervo-release[bot]",
  GIT_AUTHOR_EMAIL: "lervo-release[bot]@users.noreply.github.com",
  GIT_COMMITTER_NAME: "lervo-release[bot]",
  GIT_COMMITTER_EMAIL: "lervo-release[bot]@users.noreply.github.com",
};

/**
 * A checkout whose `origin/main` carries the release workflows and a tagged release, with release
 * pull request 7 prepared on that base, ordinary pull request 8, and one later commit on `main`
 * that leaves 7 behind.
 */
async function releaseBehind() {
  const root = await repository();
  const remote = resolve(await mkdtemp(resolve(tmpdir(), "lervo-merge-window-")), "remote.git");
  await execute("git", ["init", "--quiet", "--bare", "-b", "main", remote]);
  const git = (...args: string[]) =>
    execute("git", ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args]);
  const head = async () => (await git("rev-parse", "HEAD")).stdout.trim();
  await mkdir(resolve(root, ".github/workflows"), { recursive: true });
  await writeFile(resolve(root, ".github/workflows/release-preparation.yml"), "name: CLI\n");
  await git("add", ".github");
  await git("commit", "-q", "-m", "ci: release tooling");
  await git("tag", "-a", "v0.1.0", "-m", "Release");
  await git("remote", "add", "origin", remote);
  await git("push", "-q", "origin", "main", "v0.1.0");
  const base = await head();
  // Release pull request 7: the bot's preparation on the base as it was.
  await git("switch", "-q", "-c", "lervo/release-cli");
  await writeFile(resolve(root, "apps/release.txt"), "0.2.0\n");
  await git("add", "apps/release.txt");
  await execute("git", ["-C", root, "commit", "-q", "-m", "chore(cli): prepare release"], {
    env: { ...process.env, ...bot },
  });
  const preparation = await head();
  await git("push", "-q", "origin", "HEAD:refs/pull/7/head");
  // Ordinary pull request 8, and a later commit on main.
  await git("switch", "-q", "-c", "feature", base);
  await writeFile(resolve(root, "apps/feature.txt"), "x\n");
  await git("add", "apps/feature.txt");
  await git("commit", "-q", "-m", "feat: x");
  await git("push", "-q", "origin", "HEAD:refs/pull/8/head", "HEAD:refs/heads/feature");
  // Pull request 9 is stacked on another branch: GitHub's merge ref has that branch as its
  // first parent, which main does not contain.
  await git("push", "-q", "origin", "HEAD:refs/pull/9/head");
  await git("switch", "-q", "-c", "sena/stack", base);
  await writeFile(resolve(root, "apps/stack.txt"), "stack\n");
  await git("add", "apps/stack.txt");
  await git("commit", "-q", "-m", "feat: stack");
  await git("merge", "-q", "--no-ff", "-m", "Merge 9 into sena/stack", "feature");
  await git("push", "-q", "origin", "HEAD:refs/pull/9/merge");
  await git("switch", "-q", "feature");
  // Pull request 10: the main guard's revert of an earlier merge.
  await writeFile(resolve(root, "apps/feature.txt"), "reverted\n");
  await git("add", "apps/feature.txt");
  await execute(
    "git",
    ["-C", root, "commit", "-q", "-m", "revert: undo #1201, which turned main red"],
    {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "github-actions[bot]",
        GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com",
      },
    },
  );
  await git("push", "-q", "origin", "HEAD:refs/pull/10/head");
  await git("switch", "-q", "main");
  await writeFile(resolve(root, "apps/later.txt"), "later\n");
  await git("add", "apps/later.txt");
  await git("commit", "-q", "-m", "fix: later");
  await git("push", "-q", "origin", "main");
  return { root, remote, git, head, preparation };
}

async function answer(root: string, command: string, at = now) {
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
    at,
  );
  const parsed = JSON.parse(output.join("")) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
  };
  return parsed.hookSpecificOutput?.permissionDecisionReason ?? "";
}

describe("a release pull request merges only up to date (ADR-0725)", () => {
  it("refuses one behind the base, holds other merges in its window, and lets it merge once current", async () => {
    const { root, git, preparation } = await releaseBehind();
    const behind = await answer(root, "gh pr merge 7 --merge");
    expect(behind).toContain("release pull request #7 carries a release");
    expect(behind).toContain("gh workflow run release-preparation.yml");
    // Each preparation workflow re-prepares only its own bot tip (ADR-0749).
    expect(behind).toContain("gh workflow run release-pull-request.yml -f pull_request=<number>");
    expect(behind).toContain(
      "gh workflow run ade-release-pull-request.yml -f pull_request=<number>",
    );
    expect(behind).toContain("committed by hand, run `gh pr update-branch <number>`");
    expect(behind).toContain(`until ${minutes(60).toISOString()}`);
    expect(await readReleaseMergeWindows(root, now)).toMatchObject([
      { pullRequest: 7, preparation, expiresAt: minutes(60).toISOString() },
    ]);
    // Every worktree of the clone reads the same window.
    const common = (await git("rev-parse", "--git-common-dir")).stdout.trim();
    expect(resolve(root, common, RELEASE_MERGE_WINDOW)).toMatch(
      /lervo\/release-merge-window\.json$/u,
    );

    for (const command of [
      "gh pr merge 8 --merge",
      "gh api -X PUT repos/{owner}/{repo}/pulls/8/merge",
      "gh pr merge feature --merge",
    ])
      expect(await answer(root, command), command).toContain(
        "release pull request #7 is being brought up to date",
      );
    expect((await readGhPrMergeReleaseHeld(root, now)).map((attempt) => attempt.reason)).toEqual([
      "release_pr_behind",
      "release_merge_window",
      "release_merge_window",
      "release_merge_window",
    ]);

    // Brought up to date: main merged into the release branch, so the head contains the base.
    await git("switch", "-q", "lervo/release-cli");
    await git("merge", "-q", "--no-ff", "-m", "Merge branch 'main'", "origin/main");
    await git(
      "push",
      "-q",
      "-f",
      "origin",
      "HEAD:refs/pull/7/head",
      "HEAD:refs/heads/lervo/release-cli",
    );
    // The window was opened by number; the same release merged by branch is that release too.
    expect(await answer(root, "gh pr merge lervo/release-cli --merge")).not.toContain(
      "Lervo refused",
    );
    expect(await answer(root, "gh pr merge 7 --merge")).not.toContain("Lervo refused");
    // The window ends when it expires, even if the release never merged.
    expect(await answer(root, "gh pr merge 8 --merge", minutes(61))).not.toContain("Lervo refused");
  });

  it("lets a CLI release tagged at its head merge behind the base and opens no window", async () => {
    const { root, git, preparation } = await releaseBehind();
    expect(await answer(root, "gh pr merge 7 --merge")).toContain(
      "gh workflow run release-preparation.yml --ref main -f pull_request=<number> -f head=<sha>",
    );
    // The pinned candidate is tagged before it merges; the hook's first fetch brings the tag, and
    // the window the refusal opened holds nothing once its preparation is tagged.
    await git("tag", "-a", "v0.2.0", "-m", "Release", preparation);
    await git("push", "-q", "origin", "v0.2.0");
    await git("tag", "-d", "v0.2.0");
    expect(await answer(root, "gh pr merge 8 --merge")).not.toContain("Lervo refused");
    expect(await answer(root, "gh pr merge 7 --merge")).not.toContain("Lervo refused");
    // A tagged release that never asked first opens no window at all.
    const fresh = await releaseBehind();
    await fresh.git("tag", "-a", "v0.2.0", "-m", "Release", fresh.preparation);
    await fresh.git("push", "-q", "origin", "v0.2.0");
    expect(await answer(fresh.root, "gh pr merge 7 --merge")).not.toContain("Lervo refused");
    expect(await readReleaseMergeWindows(fresh.root, now)).toEqual([]);
    // A commit added on top of the tagged preparation is no longer the tagged bytes: refused.
    await git("switch", "-q", "lervo/release-cli");
    await writeFile(resolve(root, "apps/after.txt"), "after\n");
    await git("add", "apps/after.txt");
    await git("commit", "-q", "-m", "fix: after the tag");
    await git("push", "-q", "-f", "origin", "HEAD:refs/pull/7/head");
    expect(await answer(root, "gh pr merge 7 --merge")).toContain(
      "release pull request #7 carries a release",
    );
  });

  it("lets only a CLI release tag on a CLI preparation stand in for current main", async () => {
    // An ADE tag on the CLI preparation is not its release tag: still refused, window opened.
    const { root, git, preparation } = await releaseBehind();
    await git("tag", "-a", "ade-v0.3.0", "-m", "ADE release", preparation);
    await git("push", "-q", "origin", "ade-v0.3.0");
    expect(await answer(root, "gh pr merge 7 --merge")).toContain(
      "release pull request #7 carries a release",
    );
    expect(await answer(root, "gh pr merge 8 --merge")).toContain(
      "release pull request #7 is being brought up to date",
    );
    // A `v*` tag on an ADE preparation behind the base frees neither its merge nor its window: only
    // the CLI's tag is cut before its merge (ADR-0767), the ADE's after it.
    const ade = await releaseBehind();
    await ade.git("switch", "-q", "-c", "ade-release", "v0.1.0");
    await writeFile(resolve(ade.root, "apps/ade.txt"), "0.3.0\n");
    await ade.git("add", "apps/ade.txt");
    await ade.git("commit", "-q", "-m", "chore(ade): prepare release");
    await ade.git("push", "-q", "origin", "HEAD:refs/pull/11/head");
    await ade.git("tag", "-a", "v0.3.0", "-m", "Release", "HEAD");
    await ade.git("push", "-q", "origin", "v0.3.0");
    expect(await answer(ade.root, "gh pr merge 11 --merge")).toContain(
      "release pull request #11 carries a release",
    );
    expect(await answer(ade.root, "gh pr merge 8 --merge")).toContain(
      "release pull request #11 is being brought up to date",
    );
  });

  it("lets a merge into another branch run, holds a lookalike revert, and pauses on a red main", async () => {
    const { root, git } = await releaseBehind();
    await answer(root, "gh pr merge 7 --merge");
    // A real guard revert exists only while main is red, when the window is paused; one that only
    // looks like it is held like any other merge.
    expect(await answer(root, "gh pr merge 10 --merge")).toContain("is being brought up to date");
    expect(await answer(root, "gh pr merge 9 --merge")).not.toContain("Lervo refused");
    expect(await answer(root, "gh pr merge 8 --merge")).toContain("is being brought up to date");
    // The main guard marks main red: the release cannot be brought up to date, so nothing waits.
    await git("push", "-q", "origin", "HEAD:refs/lervo/main-red");
    expect(await answer(root, "gh pr merge 8 --merge")).not.toContain("Lervo refused");
  });

  it("closes the window once the base contains the preparation", async () => {
    const { root, git } = await releaseBehind();
    await answer(root, "gh pr merge 7 --merge");
    await git("switch", "-q", "main");
    await git("fetch", "-q", "origin", "refs/pull/7/head");
    await git("merge", "-q", "--no-ff", "-m", "Merge pull request #7", "FETCH_HEAD");
    await git("push", "-q", "origin", "main");
    // The merged release now has no tag, so ADR-0712's hold applies instead of the window.
    expect(await answer(root, "gh pr merge 8 --merge")).toContain("has no tag yet");
    await git("tag", "-a", "v0.2.0", "-m", "Release", "HEAD^2");
    await git("push", "-q", "origin", "v0.2.0");
    expect(await answer(root, "gh pr merge 8 --merge")).not.toContain("Lervo refused");
  });

  it("lets the release through after its candidate was prepared again, and closes once merged", async () => {
    const { root, git } = await releaseBehind();
    await answer(root, "gh pr merge 7 --merge");
    // Release preparation refreshes the candidate on current main: a new preparation commit.
    await git("switch", "-q", "-c", "refreshed", "origin/main");
    await writeFile(resolve(root, "apps/release.txt"), "0.2.0 refreshed\n");
    await git("add", "apps/release.txt");
    await execute("git", ["-C", root, "commit", "-q", "-m", "chore(cli): prepare release"], {
      env: { ...process.env, ...bot },
    });
    const refreshed = (await git("rev-parse", "HEAD")).stdout.trim();
    await git("push", "-q", "-f", "origin", "HEAD:refs/pull/7/head");
    expect(await answer(root, "gh pr merge 7 --merge")).not.toContain("Lervo refused");
    // Its window now waits for the refreshed preparation, so it holds others until that lands.
    expect((await readReleaseMergeWindows(root, now))[0]?.preparation).toBe(refreshed);
    expect(await answer(root, "gh pr merge 8 --merge")).toContain("is being brought up to date");
    await git("switch", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge pull request #7", "refreshed");
    await git("push", "-q", "origin", "main");
    await git("tag", "-a", "v0.2.0", "-m", "Release", refreshed);
    await git("push", "-q", "origin", "v0.2.0");
    expect(await answer(root, "gh pr merge 8 --merge")).not.toContain("Lervo refused");
  });

  it("holds a lookalike preparation under another number, and never lets it move the window", async () => {
    // Orin's probe: a commit that only looks like the release bot's preparation, on current main.
    const { root, git, preparation } = await releaseBehind();
    await answer(root, "gh pr merge 7 --merge");
    await git("switch", "-q", "-c", "spoof", "origin/main");
    await writeFile(resolve(root, "apps/spoof.txt"), "spoof\n");
    await git("add", "apps/spoof.txt");
    await execute("git", ["-C", root, "commit", "-q", "-m", "chore(cli): prepare release"], {
      env: { ...process.env, ...bot },
    });
    await git("push", "-q", "origin", "HEAD:refs/pull/12/head");
    expect(await answer(root, "gh pr merge 12 --merge")).toContain(
      "release pull request #7 is being brought up to date",
    );
    expect((await readReleaseMergeWindows(root, now))[0]?.preparation).toBe(preparation);
  });

  it("keeps the CLI's and the ADE's windows apart, and reads an ADE preparation by anyone", async () => {
    const { root, git } = await releaseBehind();
    await git("switch", "-q", "-c", "ade-release", "v0.1.0");
    await writeFile(resolve(root, "apps/ade.txt"), "0.3.0\n");
    await git("add", "apps/ade.txt");
    await git("commit", "-q", "-m", "chore(ade): prepare release");
    await git("push", "-q", "origin", "HEAD:refs/pull/11/head");
    expect(await answer(root, "gh pr merge 7 --merge")).toContain("release pull request #7");
    expect(await answer(root, "gh pr merge 11 --merge")).toContain("release pull request #11");
    expect((await readReleaseMergeWindows(root, now)).map((window) => window.pullRequest)).toEqual([
      7, 11,
    ]);
  });

  it("reads its own refs while another worktree's check holds the shared ones, and leaves none", async () => {
    // pli_cd1c5b60: every worktree's check fetched heads into one ref name, so a concurrent check
    // made Git refuse with "cannot lock ref" and the merge was refused as unreadable. Another check
    // mid-fetch holds the old shared names and, for 1.5 s, the base: longer than one ref lock wait,
    // so only waiting and the retry together read it.
    const { root, git } = await releaseBehind();
    const common = resolve(root, (await git("rev-parse", "--git-common-dir")).stdout.trim());
    await mkdir(resolve(common, "refs/lervo/merge-check"), { recursive: true });
    for (const name of ["0", "merge-0"])
      await writeFile(resolve(common, `refs/lervo/merge-check/${name}.lock`), "");
    // The base moved since this checkout's last fetch, so the check's fetch must update it.
    await git("update-ref", "refs/remotes/origin/main", "origin/main~1");
    const baseLock = resolve(common, "refs/remotes/origin/main.lock");
    await writeFile(baseLock, "");
    const released = new Promise((done) => setTimeout(() => void rm(baseLock).then(done), 1500));
    expect(await answer(root, "gh pr merge 8 --merge")).not.toContain("Lervo refused");
    await released;
    expect(await answer(root, "gh pr merge 7 --merge")).toContain(
      "release pull request #7 carries a release",
    );
    expect(await answer(root, "gh pr merge 8 --merge")).toContain(
      "release pull request #7 is being brought up to date",
    );
    expect((await git("for-each-ref", "refs/lervo/merge-check")).stdout).toBe("");
  });

  it("refuses what it cannot read: a GraphQL merge, a missing head, and a broken window record", async () => {
    const { root, git } = await releaseBehind();
    const unreadable = "Git could not tell whether a release holds it";
    expect(
      await answer(
        root,
        `gh api graphql -f query='mutation { mergePullRequest(input: {}) { x } }'`,
      ),
    ).toContain(unreadable);
    expect(await answer(root, "gh pr merge 404 --merge")).toContain(unreadable);
    expect(
      await answer(root, "gh api -X PUT https://api.github.com/repos/{owner}/{repo}/pulls/7/merge"),
    ).toContain("release pull request #7 carries a release");
    const common = (await git("rev-parse", "--git-common-dir")).stdout.trim();
    await writeFile(resolve(root, common, RELEASE_MERGE_WINDOW), "{ not json");
    expect(await answer(root, "gh pr merge 8 --merge")).toContain(unreadable);
  });

  it("extends a window by an hour per refusal, at most three hours in all per release", async () => {
    const root = await repository();
    const window = {
      release: "cli" as const,
      pullRequest: 7,
      preparation: "c".repeat(40),
      sessionDigest: "sha256:s",
      agentId: null,
    };
    const unmerged = async () => false;
    await openReleaseMergeWindow(root, window, now, unmerged);
    expect((await openReleaseMergeWindow(root, window, minutes(50), unmerged))?.expiresAt).toBe(
      minutes(110).toISOString(),
    );
    // A refreshed preparation of the same release keeps its window and its time.
    const refreshed = { ...window, preparation: "e".repeat(40) };
    expect((await openReleaseMergeWindow(root, refreshed, minutes(100), unmerged))?.expiresAt).toBe(
      minutes(160).toISOString(),
    );
    expect(await openReleaseMergeWindow(root, window, minutes(150), unmerged)).toMatchObject({
      openedAt: now.toISOString(),
      expiresAt: minutes(180).toISOString(),
    });
    expect(await readReleaseMergeWindows(root, minutes(179))).toHaveLength(1);
    expect(await readReleaseMergeWindows(root, minutes(180))).toEqual([]);
    // After three hours the same release never opens a window again; the ADE's does.
    expect(await openReleaseMergeWindow(root, refreshed, minutes(200), unmerged)).toBeNull();
    expect(
      await openReleaseMergeWindow(root, { ...window, release: "ade" }, minutes(200), unmerged),
    ).toMatchObject({
      openedAt: minutes(200).toISOString(),
      expiresAt: minutes(260).toISOString(),
    });
    // The next CLI release, once the last one landed, starts afresh.
    expect(
      await openReleaseMergeWindow(
        root,
        { ...window, preparation: "f".repeat(40) },
        minutes(210),
        async () => true,
      ),
    ).toMatchObject({ openedAt: minutes(210).toISOString() });
  });
});
