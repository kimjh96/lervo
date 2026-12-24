import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  decisionTextHash,
  openDecisionComparisonStore,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";
import { describe, expect, it, onTestFinished } from "vitest";

import {
  decisionContextBeforeAction,
  decisionDifferencesAtStop,
  requestDecisionComparisons,
} from "../src/decision-comparison-checkout.js";
import { runKnowledgeCommand } from "../src/knowledge-command.js";
import { runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { knowledgeGitHookScript } from "../src/knowledge-git-hooks.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";

const OLDER = "docs/decisions/0001-wait.md";
const NEWER = "docs/decisions/0002-limit.md";
const older =
  "# ADR-0001: Wait\n\nStatus: `accepted`\n\n## Decision\n\nA caller waits ten minutes.\n";
const newer =
  "# ADR-0002: Limit\n\nStatus: `proposed`\n\n## Decision\n\nA caller waits one minute.\n";
const now = new Date("2026-12-24T00:00:00.000Z");
const environment = { PATH: process.env.PATH, HOME: process.env.HOME };

/** A repository with one merged decision, and a second one written but not committed. */
async function checkout() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-checkout-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_decisioncheckout" }));
  await write(OLDER, older);
  git("add", "-A");
  git("commit", "-q", "-m", "docs: start");
  await write(NEWER, newer);
  return { root, git, write };
}

function inStore<T>(root: string, use: (store: DecisionComparisonStore) => T): T {
  const store = openDecisionComparisonStore(root, "create")!;
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** What the resident writes once both of its answers say the two records differ. */
function answerDiffers(root: string): void {
  const record = decisionTextHash(newer, "0002");
  const at = now.toISOString();
  inStore(root, (store) =>
    store.save(
      {
        record,
        path: NEWER,
        pickedAt: at,
        leftOut: 0,
        calls: 3,
        tokens: 900,
        unmeasuredCalls: 0,
        failures: 0,
        reason: null,
        retryAt: null,
        updatedAt: at,
      },
      [
        {
          record,
          older: OLDER,
          olderHash: decisionTextHash(older, "0001"),
          state: "differs",
          olderQuote: "A caller waits ten minutes.",
          newQuote: "A caller waits one minute.",
          why: "Two lengths for one wait.",
          toldAt: null,
        },
      ],
    ),
  );
}

const requests = (root: string) => inStore(root, (store) => store.requests());
const before = (root: string, command: string) =>
  decisionContextBeforeAction({
    workingDirectory: root,
    calls: knowledgeReading("claude")!.toolCalls("Bash", { command }, root),
    now,
  });

async function command(root: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runKnowledgeCommand(["decisions", ...args], {
    cwd: root,
    stdout: (message: string) => out.push(message),
    stderr: (message: string) => err.push(message),
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("asking for a comparison at a commit (ADR-0928)", () => {
  it("names the staged bytes of each decision record at the Git hook", async () => {
    const { root, git, write } = await checkout();
    await write("docs/notes.md", "# Notes\n");
    git("add", "-A");
    // The file changes after it was staged; the commit holds the staged bytes.
    await write(NEWER, `${newer}\nLater.\n`);
    const err: string[] = [];
    const io = { cwd: root, stdout: () => {}, stderr: (message: string) => err.push(message) };
    expect(await runKnowledgeGate(["--action", "commit"], io, environment)).toBe(0);
    expect(requests(root)).toMatchObject([
      { checkout: root, path: NEWER, blob: git("rev-parse", `:${NEWER}`) },
    ]);
    expect(err.join("")).not.toContain("decision_comparison");
  });

  it("asks before the command only where Lervo's own hook does not", async () => {
    const { root, git } = await checkout();
    expect(await before(root, "git add -A && git commit -m x")).toBeNull();
    const [asked] = requests(root);
    // Nothing was staged, and the object the commit will hold is already readable.
    expect(git("cat-file", "blob", asked!.blob)).toBe(newer.trim());

    const hooked = await checkout();
    await writeFile(
      resolve(hooked.root, ".git/hooks/pre-commit"),
      knowledgeGitHookScript("pre-commit"),
    );
    expect(await before(hooked.root, "git commit -am x")).toBeNull();
    expect(openDecisionComparisonStore(hooked.root, "existing")).toBeNull();
  });

  it("leaves no store behind for a commit without a decision record", async () => {
    const { root, git, write } = await checkout();
    await rm(resolve(root, NEWER));
    await write("docs/notes.md", "# Notes\n");
    git("add", "-A");
    expect(
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now }),
    ).toBeNull();
    expect(openDecisionComparisonStore(root, "existing")).toBeNull();
  });

  it("says so when it could not ask, and does not hold the commit", async () => {
    const { root, git, write } = await checkout();
    git("add", "-A");
    await write(".lervo/state/decision-comparisons.sqlite/blocked", "");
    expect(
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now }),
    ).toContain("[decision_comparison_not_requested]");
  });
});

describe("telling the agent that wrote the decision (ADR-0928)", () => {
  it("shows a difference at one Stop, and again before every push and merge", async () => {
    const { root, git } = await checkout();
    const stop = () => decisionDifferencesAtStop({ workingDirectory: root, now });
    expect(await stop()).toBeNull();
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now });
    // Not compared yet: no Stop waits for it, and a push says that it is not known.
    expect(await stop()).toBeNull();
    expect(await before(root, "git push origin main")).toContain(
      `Not compared with older decision records yet: ${NEWER}`,
    );
    answerDiffers(root);
    expect(await stop()).toContain(`${NEWER} decides differently from ${OLDER}`);
    expect(await stop()).toBeNull();
    for (const action of ["git push origin main", "gh pr merge 1 --merge"])
      expect(await before(root, action)).toContain(`${NEWER} decides differently from ${OLDER}`);
    expect(await before(root, "git status")).toBeNull();
  });

  it("says that the state is unknown when the store cannot be read", async () => {
    const { root, write } = await checkout();
    await write(".lervo/state/decision-comparisons.sqlite/blocked", "");
    expect(await before(root, "git push origin main")).toContain(
      "[decision_comparison_unreadable]",
    );
    expect(await decisionDifferencesAtStop({ workingDirectory: root, now })).toBeNull();
  });
});

describe("lervo knowledge decisions (ADR-0928)", () => {
  it("lists a difference until it is kept with a reason", async () => {
    const { root, git } = await checkout();
    expect((await command(root)).out).toContain("has compared no decision record");
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now });
    answerDiffers(root);
    const listed = await command(root);
    expect(listed.out).toContain("This checkout's new decisions: 1 undeclared differences");
    expect(listed.out).toContain('older: "A caller waits ten minutes."');
    expect((await command(root, "keep", NEWER, OLDER)).code).toBe(1);
    expect(await command(root, "keep", NEWER, OLDER, "--reason", "two callers")).toMatchObject({
      code: 0,
      err: "",
    });
    expect(JSON.parse((await command(root, "--json")).out)).toMatchObject({
      status: "compared",
      kept: 1,
      checkout: { differences: [], waiting: [] },
    });
    expect(await before(root, "git push origin main")).toBeNull();
  });

  it("refuses to keep a pair it never found different", async () => {
    const { root } = await checkout();
    inStore(root, () => undefined);
    const refused = await command(root, "keep", NEWER, OLDER, "--reason", "both hold");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("decision_difference_missing");
  });
});
