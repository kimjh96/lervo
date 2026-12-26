import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openDecisionComparisonStore } from "@lervo/repository-knowledge";
import { describe, expect, it, onTestFinished } from "vitest";

import { runKnowledgeCommand } from "../src/knowledge-command.js";
import { decisionStatusBeforeAction } from "../src/decision-status-checkout.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";

const now = new Date("2026-12-26T00:00:00.000Z");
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
    expect(await before(root, "git push")).toContain("[decision_status_unreadable]");
  });

  it("checks nothing outside a Lervo repository", async () => {
    const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-status-none-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    expect(await before(root, "git push")).toBeNull();
  });
});

describe("the merged records that still say proposed, in the command (ADR-0990)", () => {
  it("lists them as main holds them, with what each says is missing", async () => {
    const { root, git, commit } = await checkout();
    const noted = "docs/decisions/0002-limit.md";
    git("switch", "-q", "main");
    await commit(noted, text("`proposed` (step 2 is not built)").replace("0001", "0002"));
    git("switch", "-q", "work");
    // Accepted here only; the default branch still says proposed.
    await commit(RECORD, text("`accepted`"));
    const store = openDecisionComparisonStore(root, "create", { now })!;
    try {
      store.replaceMergedTexts(
        [RECORD, noted].map((path) => ({
          path,
          blob: git("rev-parse", `main:${path}`),
          contentHash: "content",
          decisionHash: `decision ${path}`,
        })),
        [],
      );
    } finally {
      store.close();
    }
    const run = async (...args: string[]) => {
      const out: string[] = [];
      const io = {
        cwd: root,
        stdout: (message: string) => out.push(message),
        stderr: () => undefined,
      };
      expect(await runKnowledgeCommand(["decisions", ...args], io)).toBe(0);
      return out.join("");
    };
    const listed = await run();
    expect(listed).toContain("still say proposed: 2, 1 without what is missing.");
    expect(listed).toContain(`  proposed: ${noted} (step 2 is not built)\n`);
    expect(JSON.parse(await run("--json"))).toMatchObject({
      proposed: [
        { path: RECORD, missing: null },
        { path: noted, missing: "step 2 is not built" },
      ],
    });
  });
});
