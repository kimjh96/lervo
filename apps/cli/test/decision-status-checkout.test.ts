import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { decisionStatusAtStop, retriedStatusChecks } from "../src/decision-status-checkout.js";
import { runKnowledgeDecisions } from "../src/knowledge-decisions-command.js";
import { stopBlockReason } from "../src/terminal-stop-decision.js";
import {
  before,
  checkout,
  kept,
  markersOf,
  NOW,
  partFromMain,
  RECORD,
  text,
} from "./decision-status-fixture.js";
import { limitedTo } from "./hook-delivery-fixture.js";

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
    limitedTo({ decisionStatus: 500 });
    await withGit(root, "exec sleep 3");
    const words = await before(root, "git push");
    expect(words).toMatch(/^\[decision_status_timeout\]/u);
    expect(words).not.toContain("[decision_status_unreadable]");
  });

  it("finishes at Stop what a push went on without, about the commit that was pushed", async () => {
    const { root, git } = await checkout();
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    // Only the comparison is slow, so the push still learns which commits it is about.
    const restore = await withGit(
      root,
      `case "$*" in *diff*) exec sleep 60;; esac\nexec ${real} "$@"`,
    );
    const ample = limitedTo({ decisionStatus: 5_000 });
    expect(await before(root, "git push")).toContain("This turn's end checks it again.");
    ample();
    expect(await kept(root)).toEqual([`${git("rev-parse", "HEAD")}.json`]);
    restore();
    git("switch", "-q", "main");
    const stop = { providerSessionId: "session-1", lastAssistantMessage: "Pushed." };
    const block = await stopBlockReason(null, root, "claude", stop, null, {
      cwd: root,
      stderr: () => undefined,
    });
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
