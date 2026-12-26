import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { decisionStatusBeforeAction } from "../src/decision-status-checkout.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";

const RECORD = "docs/decisions/0001-wait.md";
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
  });

describe("a decision left proposed, before a push or a merge (ADR-0990)", () => {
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
    // Main now shares no commit with the branch, so Git cannot tell what the branch adds.
    git("branch", "-f", "main", git("commit-tree", "HEAD^{tree}", "-m", "chore: apart"));
    const words = await before(root, "git push");
    expect(words).toContain("[decision_status_unreadable]: The checkout shares no commit");
  });

  it("says that it could not look for the repository, and does not take that for none", async () => {
    const { root } = await checkout();
    const closed = resolve(root, "closed");
    await mkdir(closed);
    await chmod(closed, 0o000);
    onTestFinished(() => chmod(closed, 0o700));
    expect(await before(resolve(closed, "inside"), "git push")).toMatch(
      /\[decision_status_unreadable\]: EACCES/u,
    );
  });

  it("says that it ran out of time, apart from a failure", async () => {
    const { root } = await checkout();
    const programs = resolve(root, "programs");
    await mkdir(programs);
    await writeFile(resolve(programs, "git"), "#!/bin/sh\nexec sleep 3\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${programs}:${process.env.PATH}`);
    onTestFinished(() => void vi.unstubAllEnvs());
    const words = await before(root, "git push");
    expect(words).toContain("[decision_status_timeout]");
    expect(words).not.toContain("[decision_status_unreadable]");
  });

  it("checks nothing outside a Lervo repository", async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-none-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    expect(await before(root, "git push")).toBeNull();
  });
});
