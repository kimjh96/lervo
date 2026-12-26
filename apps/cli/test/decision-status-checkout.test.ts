import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  decisionStatusAtStop,
  decisionStatusBeforeAction,
  retriedStatusChecks,
} from "../src/decision-status-checkout.js";
import { runKnowledgeDecisions } from "../src/knowledge-decisions-command.js";
import { stopBlockReason } from "../src/terminal-stop-decision.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";

const RECORD = "docs/decisions/0001-wait.md";
const NOW = new Date("2026-12-26T06:00:00.000Z");
const text = (status: string) =>
  `# ADR-0001: Wait\n\nStatus: ${status}\n\n## Decision\n\nA caller waits.\n`;

/** A branch whose one commit cites a record that `main` holds as proposed. */
async function checkout() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const commit = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
    git("add", "-A");
    git("commit", "-q", "-m", "chore: step");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_decisionstatus" }));
  await commit(RECORD, text("`proposed`"));
  git("switch", "-q", "-c", "work");
  await commit("src/wait.ts", "// ADR-0001: waits.\nexport const wait = 1;\n");
  return { root, git, commit };
}

const before = (root: string, command: string) =>
  decisionStatusBeforeAction({
    workingDirectory: root,
    calls: knowledgeReading("claude")!.toolCalls("Bash", { command }, root),
    now: NOW,
  });

/** The checks a push or a merge went on without, as the checkout keeps them. */
const markersOf = (root: string) => resolve(root, ".git/lervo/decision-status-unfinished");
const kept = (root: string) => readdir(markersOf(root)).catch(() => []);

/** Puts a `git` first on the path that runs `script`; the returned function takes it away. */
async function withGit(root: string, script: string): Promise<() => void> {
  const programs = resolve(root, "programs");
  await mkdir(programs, { recursive: true });
  await writeFile(resolve(programs, "git"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  vi.stubEnv("PATH", `${programs}:${path}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  return () => void vi.stubEnv("PATH", path);
}

/** Makes main share no commit with the branch, so Git cannot tell what the branch adds. */
const partFromMain = (git: (...args: string[]) => string) =>
  git("branch", "-f", "main", git("commit-tree", "HEAD^{tree}", "-m", "chore: apart"));

describe("a decision left proposed, before a push or a merge (ADR-0995)", () => {
  it.each(["git push origin HEAD:work", "gh pr merge 1 --merge"])(
    "names the record and the code before %s",
    async (command) => {
      const { root } = await checkout();
      const words = await before(root, command);
      expect(words).toContain(`- ${RECORD}: src/wait.ts cites it.`);
      expect(words).toContain("[decision_left_proposed]");
    },
  );

  it("says nothing before a commit or a read", async () => {
    const { root } = await checkout();
    expect(await before(root, "git commit -m 'chore: step'")).toBeNull();
    expect(await before(root, "git status")).toBeNull();
  });

  it.each(["`accepted`", "`proposed` (the reader is not built)"])(
    "says nothing once the branch writes %s",
    async (status) => {
      const { root, commit } = await checkout();
      await commit(RECORD, text(status));
      expect(await before(root, "git push")).toBeNull();
    },
  );

  it("says that it could not read the branch, with a code", async () => {
    const { root, git } = await checkout();
    partFromMain(git);
    const words = await before(root, "git push");
    expect(words).toMatch(/^\[decision_status_unreadable\] fatal: .+: no merge base/u);
  });

  it("says that it could not look for the repository, and does not take that for none", async () => {
    const { root } = await checkout();
    const closed = resolve(root, "closed");
    await mkdir(closed);
    await chmod(closed, 0o000);
    onTestFinished(() => chmod(closed, 0o700));
    expect(await before(resolve(closed, "inside"), "git push")).toMatch(
      /^\[decision_status_unreadable\] EACCES/u,
    );
  });

  it("says that it ran out of time, apart from a failure", async () => {
    const { root } = await checkout();
    await withGit(root, "exec sleep 3");
    const words = await before(root, "git push");
    expect(words).toMatch(/^\[decision_status_timeout\]/u);
    expect(words).not.toContain("[decision_status_unreadable]");
  });

  it("finishes at Stop what a push went on without, about the commit that was pushed", async () => {
    const { root, git } = await checkout();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    // Only the comparison is slow, so the push still learns which commits it is about.
    const restore = await withGit(root, `case "$*" in *diff*) sleep 3;; esac\nexec ${real} "$@"`);
    expect(await before(root, "git push")).toContain("This turn's end checks it again.");
    expect(await kept(root)).toEqual([`${git("rev-parse", "HEAD")}.json`]);
    restore();
    git("switch", "-q", "main");
    const stop = { providerSessionId: "session-1", lastAssistantMessage: "Pushed." };
    const block = await stopBlockReason(null, root, "claude", stop, null, { cwd: root });
    expect(block).toContain(`- ${RECORD}: src/wait.ts cites`);
    expect(await kept(root)).toEqual([]);
    expect(await decisionStatusAtStop(root, null)).toBeNull();
  });

  it("holds one Stop once for a check that fails again, and leaves it to the command", async () => {
    const { root } = await checkout();
    await withGit(root, "exit 7");
    await before(root, "git push");
    expect(await kept(root)).toEqual(["unknown.json"]);
    expect(await decisionStatusAtStop(root, null)).toMatch(/^\[decision_status_unreadable\]/u);
    expect(await decisionStatusAtStop(root, null)).toBeNull();
    expect(await kept(root)).toEqual(["unknown.json"]);
    vi.unstubAllEnvs();
    const said: string[] = [];
    const io = { cwd: root, stdout: (line: string) => said.push(line), stderr: () => undefined };
    await runKnowledgeDecisions([], io as never, NOW);
    expect(said.join("")).toContain("[decision_left_proposed]");
    expect(await kept(root)).toEqual([]);
  });

  it("forgets a kept check once a later push finishes it", async () => {
    const { root } = await checkout();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const restore = await withGit(root, `case "$*" in *diff*) exit 7;; esac\nexec ${real} "$@"`);
    await before(root, "git push");
    expect(await kept(root)).toHaveLength(1);
    restore();
    await before(root, "git push");
    expect(await kept(root)).toEqual([]);
  });

  it("keeps the newest 20 checks, and names the one that made room", async () => {
    const { root, git } = await checkout();
    const markers = markersOf(root);
    await mkdir(markers, { recursive: true });
    for (let step = 0; step < 20; step += 1) {
      const head = String(step).padStart(40, "0");
      const at = new Date(NOW.getTime() - (20 - step) * 60_000).toISOString();
      const failure = { code: "decision_status_timeout", reason: "It took longer." };
      const check = { at, ...failure, range: { base: head, head }, told: true };
      await writeFile(resolve(markers, `${head}.json`), JSON.stringify(check));
    }
    partFromMain(git);
    const oldest = "0".repeat(40);
    expect(await before(root, "git push")).toContain(
      `\n[decision_status_timeout] The check of ${oldest} from 2026-12-26T05:40`,
    );
    const names = await kept(root);
    expect(names).toHaveLength(20);
    expect(names).not.toContain(`${oldest}.json`);
    expect(names).toContain(`${git("rev-parse", "HEAD")}.json`);
  });

  it("reads the records of the pushed commit, not of the branch the checkout is on", async () => {
    const { root, git } = await checkout();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const restore = await withGit(root, `case "$*" in *diff*) exit 7;; esac\nexec ${real} "$@"`);
    await before(root, "git push");
    restore();
    git("switch", "-q", "-c", "older");
    git("rm", "-q", RECORD);
    git("commit", "-qm", "chore: leave the record out");
    expect(await decisionStatusAtStop(root, null)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    expect(await kept(root)).toEqual([]);
  });

  it.each([
    ["an empty file", ""],
    ["other JSON", '{"at":"2026-12-26T06:00:00.000Z"}'],
  ])("says once that %s holds no check, and still makes the others", async (_, content) => {
    const { root } = await checkout();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const restore = await withGit(root, `case "$*" in *diff*) exit 7;; esac\nexec ${real} "$@"`);
    await before(root, "git push");
    restore();
    const broken = resolve(markersOf(root), `${"a".repeat(40)}.json`);
    await writeFile(broken, content);
    const words = await decisionStatusAtStop(root, null);
    expect(words).toContain(`[decision_status_unreadable] ${broken}: `);
    expect(words).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    expect(await kept(root)).toEqual([]);
    expect(await decisionStatusAtStop(root, null)).toBeNull();
  });

  it("keeps nothing and holds no Stop in a Lervo project without Git", async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-nogit-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_withoutgit" }));
    expect(await decisionStatusAtStop(root, NOW)).toBeNull();
    expect(await retriedStatusChecks(root)).toBeNull();
    const words = await before(root, "git push");
    expect(words).toMatch(/^\[decision_status_unreadable\]/u);
    // Nothing is kept there, so no later check may be promised.
    expect(words).not.toContain("lervo knowledge decisions");
    expect(words).not.toContain("checks it again");
  });

  it("checks nothing outside a Lervo repository", async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-none-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    expect(await before(root, "git push")).toBeNull();
  });
});

describe("a decision left proposed, in the branch heads a turn pushed (ADR-0995)", () => {
  const TURN = new Date("2026-12-26T06:00:00.400Z");

  /** The lines Lervo's `pre-push` hook leaves for the pushes of a checkout. */
  async function pushed(root: string, ...lines: readonly [commit: string, at: string][]) {
    await mkdir(resolve(root, ".git/lervo"), { recursive: true });
    const text = lines.map(([commit, at]) => `${commit} refs/heads/work ${at} origin\n`).join("");
    await writeFile(resolve(root, ".git/lervo/pushed"), text);
  }

  it("names what a push of another branch carries, in the turn that pushed it", async () => {
    const { root, git } = await checkout();
    git("switch", "-q", "main");
    expect(await before(root, "git push origin work")).toBeNull();
    await pushed(root, [git("rev-parse", "work"), "2026-12-26T06:00:00Z"]);
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    // The turn's end still finds the marker, and a later turn is not held for it.
    expect(await readdir(resolve(root, ".git/lervo"))).toContain("pushed");
    expect(await decisionStatusAtStop(root, new Date("2026-12-26T07:00:00.000Z"))).toBeNull();
  });

  /** A `main` whose remote has the proposed record, and the push of one more commit to it. */
  async function pushedToMain() {
    const { root, git, commit } = await checkout();
    git("switch", "-q", "main");
    const remote = resolve(root, ".git/remote.git");
    git("init", "-q", "--bare", remote);
    git("remote", "add", "origin", remote);
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T05:00:00Z");
    onTestFinished(() => void vi.unstubAllEnvs());
    git("push", "-q", "origin", "main");
    // One command commits and pushes, so the check before it finds nothing to say.
    expect(await before(root, "git commit -am 'chore: step' && git push")).toBeNull();
    await commit("src/wait.ts", "// ADR-0001: waits.\nexport const wait = 1;\n");
    await pushed(root, [git("rev-parse", "main"), "2026-12-26T06:01:00Z"]);
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:01:00Z");
    git("push", "-q", "origin", "main");
    expect(git("rev-parse", "origin/main")).toBe(git("rev-parse", "main"));
    return { root, git, commit };
  }

  it("names what one command committed and pushed to the default branch", async () => {
    const { root } = await pushedToMain();
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("names nothing that the default branch held before the push", async () => {
    const { root, git, commit } = await pushedToMain();
    await commit("src/other.ts", "export const other = 1;\n");
    await pushed(root, [git("rev-parse", "main"), "2026-12-26T06:05:00Z"]);
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:05:01Z");
    git("push", "-q", "origin", "main");
    expect(await decisionStatusAtStop(root, TURN)).toBeNull();
  });

  it("names nothing that the default branch held before a push of another branch", async () => {
    const { root, git, commit } = await pushedToMain();
    git("switch", "-qc", "next");
    await commit("src/other.ts", "export const other = 1;\n");
    await pushed(root, [git("rev-parse", "next"), "2026-12-26T06:05:00Z"]);
    expect(await decisionStatusAtStop(root, TURN)).toBeNull();
  });

  it("finds the default branch behind many later updates of it", async () => {
    const { root, git } = await pushedToMain();
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:02:00Z");
    for (let step = 0; step < 60; step += 1)
      git("update-ref", "-m", "fetch", "refs/remotes/origin/main", step % 2 ? "main" : "main~1");
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("says that it is unknown when Git kept no log of the default branch", async () => {
    const { root } = await pushedToMain();
    await rm(resolve(root, ".git/logs/refs/remotes"), { recursive: true });
    const words = await decisionStatusAtStop(root, TURN);
    expect(words).toMatch(
      /^\[decision_status_unreadable\] Git's log of refs\/remotes\/origin\/main/u,
    );
  });

  it("makes a check kept without its commits after the push reached the default branch", async () => {
    const { root } = await pushedToMain();
    await mkdir(markersOf(root), { recursive: true });
    const failure = { code: "decision_status_timeout", reason: "It took longer." };
    const check = { at: "2026-12-26T06:01:00.500Z", ...failure, range: null, told: false };
    await writeFile(resolve(markersOf(root), "unknown.json"), JSON.stringify(check));
    expect(await decisionStatusAtStop(root, null)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
    expect(await kept(root)).toEqual([]);
  });

  it("holds only the turn that pushed for a marker that cannot be read", async () => {
    const { root, git } = await checkout();
    await pushed(root, [git("rev-parse", "HEAD"), "2026-12-26T06:01:00Z"]);
    const marker = resolve(root, ".git/lervo/pushed");
    const at = new Date("2026-12-26T06:01:00.000Z");
    await utimes(marker, at, at);
    await chmod(marker, 0o000);
    expect(await decisionStatusAtStop(root, TURN)).toMatch(
      /^\[decision_status_unreadable\] EACCES/u,
    );
    expect(await decisionStatusAtStop(root, new Date("2026-12-26T07:00:00.000Z"))).toBeNull();
  });

  it("checks only the newest head of a branch", async () => {
    const { root, git, commit } = await checkout();
    const first = git("rev-parse", "HEAD");
    await commit(RECORD, text("`accepted`"));
    await pushed(
      root,
      [first, "2026-12-26T06:01:00Z"],
      [git("rev-parse", "HEAD"), "2026-12-26T06:02:00Z"],
    );
    expect(await decisionStatusAtStop(root, TURN)).toBeNull();
  });

  it("holds one Stop once when the pushed head cannot be compared, and keeps it", async () => {
    const { root, git } = await checkout();
    const head = git("rev-parse", "HEAD");
    partFromMain(git);
    await pushed(root, [head, "2026-12-26T06:01:00Z"]);
    expect(await decisionStatusAtStop(root, TURN)).toMatch(/^\[decision_status_unreadable\]/u);
    expect(await kept(root)).toEqual([`${head}.json`]);
    expect(await decisionStatusAtStop(root, TURN)).toBeNull();
  });
});
