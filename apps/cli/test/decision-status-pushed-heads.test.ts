import { chmod, mkdir, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { decisionStatusAtStop } from "../src/decision-status-checkout.js";
import {
  before,
  checkout,
  kept,
  markersOf,
  partFromMain,
  RECORD,
  text,
} from "./decision-status-fixture.js";

describe("a decision left proposed, in the branch heads a turn pushed (ADR-0995)", () => {
  const TURN = new Date("2026-12-26T06:00:00.400Z");
  const LOG_SILENT =
    /^\[decision_status_unreadable\] Git's log of refs\/remotes\/origin\/main does not say/u;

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
    /** One more commit on `main`, pushed at `at` in the same checkout. */
    const push = async (path: string, content: string, at: string) => {
      const first = git("rev-parse", "main");
      vi.stubEnv("GIT_COMMITTER_DATE", at);
      await commit(path, content);
      await pushed(root, [first, "2026-12-26T06:01:00Z"], [git("rev-parse", "main"), at]);
      git("push", "-q", "origin", "main");
    };
    return { root, git, commit, push };
  }

  it("names what one command committed and pushed to the default branch", async () => {
    const { root } = await pushedToMain();
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("names nothing that the default branch held before the turn's push", async () => {
    const { root, push } = await pushedToMain();
    await push("src/other.ts", "export const other = 1;\n", "2026-12-26T06:05:00Z");
    expect(await decisionStatusAtStop(root, new Date("2026-12-26T06:03:00.000Z"))).toBeNull();
  });

  it("names what an earlier push of the turn brought to the default branch", async () => {
    const { root, push } = await pushedToMain();
    await push("src/other.ts", "export const other = 1;\n", "2026-12-26T06:05:00Z");
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("names nothing that a later push of the turn settled", async () => {
    const { root, push } = await pushedToMain();
    await push(RECORD, text("`accepted`"), "2026-12-26T06:05:00Z");
    expect(await decisionStatusAtStop(root, TURN)).toBeNull();
  });

  it("names what the default branch took from a branch that the turn pushed again", async () => {
    const { root, git, commit } = await checkout();
    // Its log starts where the branch left it, then takes the pushed head in a merge of its own.
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T05:00:00Z");
    onTestFinished(() => void vi.unstubAllEnvs());
    git("update-ref", "--create-reflog", "refs/remotes/origin/main", "main");
    const first = git("rev-parse", "work");
    const merge = git(
      "commit-tree",
      "work^{tree}",
      "-p",
      "main",
      "-p",
      "work",
      "-m",
      "chore: merge",
    );
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:02:00Z");
    git("update-ref", "-m", "fetch", "refs/remotes/origin/main", merge);
    await commit("src/other.ts", "export const other = 1;\n");
    await pushed(
      root,
      [first, "2026-12-26T06:01:00Z"],
      [git("rev-parse", "work"), "2026-12-26T06:05:00Z"],
    );
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("names the record of a head that was pushed twice", async () => {
    const { root, git } = await pushedToMain();
    const head = git("rev-parse", "main");
    await pushed(root, [head, "2026-12-26T06:01:00Z"], [head, "2026-12-26T06:05:00Z"]);
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it.each(["main", "next"])(
    "names nothing that someone else merged, fetched in the second of a push of %s",
    async (branch) => {
      // The commit that cites the record arrives by a fetch, and is not a push of this checkout.
      const { root, git, commit } = await pushedToMain();
      const at = "2026-12-26T06:01:00Z";
      if (branch !== "main") git("switch", "-qc", branch);
      await commit("src/other.ts", "export const other = 1;\n");
      await pushed(root, [git("rev-parse", "HEAD"), at]);
      if (branch === "main") git("push", "-q", "origin", "main");
      expect(await decisionStatusAtStop(root, TURN)).toBeNull();
    },
  );

  it("names what the first push of a fresh clone brought to the default branch", async () => {
    const { root, git } = await pushedToMain();
    // A clone writes no log of the remote's branches until one of them moves.
    const log = resolve(root, ".git/logs/refs/remotes/origin/main");
    const newest = (await readFile(log, "utf8")).trim().split("\n").at(-1)!;
    expect(newest).toContain(`${git("rev-parse", "main~1")} ${git("rev-parse", "main")} `);
    await writeFile(log, `${newest}\n`);
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it("says that it is unknown at the push that created the default branch", async () => {
    const { root, git } = await pushedToMain();
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:01:00Z");
    git("update-ref", "-d", "refs/remotes/origin/main");
    git("update-ref", "--create-reflog", "refs/remotes/origin/main", "main");
    expect(await decisionStatusAtStop(root, TURN)).toMatch(LOG_SILENT);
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
    const later = git("commit-tree", "main^{tree}", "-p", "main", "-m", "chore: later");
    vi.stubEnv("GIT_COMMITTER_DATE", "2026-12-26T06:02:00Z");
    for (let step = 0; step < 60; step += 1)
      git("update-ref", "-m", "fetch", "refs/remotes/origin/main", step % 2 ? "main" : later);
    expect(await decisionStatusAtStop(root, TURN)).toContain(`- ${RECORD}: src/wait.ts cites it.`);
  });

  it.each([
    ["kept no log", (log: string) => rm(log)],
    ["emptied its log", (log: string) => writeFile(log, "")],
  ])("says that it is unknown when Git %s of the default branch", async (_, lose) => {
    const { root } = await pushedToMain();
    await lose(resolve(root, ".git/logs/refs/remotes/origin/main"));
    expect(await decisionStatusAtStop(root, TURN)).toMatch(LOG_SILENT);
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

  it("names nothing for a pushed head that a later push replaced", async () => {
    const { root, git, commit } = await checkout();
    const first = git("rev-parse", "HEAD");
    git("reset", "-q", "--hard", "main");
    await commit("src/wait.ts", "export const wait = 1;\n");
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
