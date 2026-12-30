import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  decisionTextHash,
  openDecisionComparisonStore,
  type DecisionComparisonStore,
  type DecisionPair,
} from "@lervo/repository-knowledge";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  decisionContextBeforeAction,
  decisionDifferencesAtStop,
  requestDecisionComparisons,
} from "../src/decision-comparison-checkout.js";
import { runKnowledgeCommand } from "../src/knowledge-command.js";
import { runKnowledgeGate } from "../src/knowledge-gate-command.js";
import { knowledgeGitHookScript } from "../src/knowledge-git-hooks.js";
import { knowledgeReading } from "../src/terminal-knowledge-reading.js";
import { limitedTo } from "./hook-delivery-fixture.js";

const OLDER = "docs/decisions/0001-wait.md";
const NEWER = "docs/decisions/0002-limit.md";
const older =
  "# ADR-0001: Wait\n\nStatus: `accepted`\n\n## Decision\n\nA caller waits ten minutes.\n";
const newer =
  "# ADR-0002: Limit\n\nStatus: `proposed`\n\n## Decision\n\nA caller waits one minute.\n";
const other = "# ADR-0003: Other\n\nStatus: `proposed`\n\n## Decision\n\nA caller may cancel.\n";
const now = new Date("2026-12-24T00:00:00.000Z");
/** More than a busy host needs, where the hook's own limits are not what is tested. */
const limitMs = 20_000;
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
  const store = openDecisionComparisonStore(root, "create", { now })!;
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** What the resident writes once both of its answers say the two records differ, or as given. */
function answerDiffers(
  root: string,
  answer: { reason?: string; leftOut?: number; pair?: Partial<DecisionPair> } = {},
): void {
  const record = decisionTextHash(newer, "0002");
  const at = now.toISOString();
  inStore(root, (store) =>
    store.save(
      {
        record,
        path: NEWER,
        pickedAt: at,
        leftOut: answer.leftOut ?? 0,
        calls: 3,
        tokens: 900,
        unmeasuredCalls: 0,
        failures: 0,
        reason: answer.reason ?? null,
        retryAt: null,
        updatedAt: at,
        toldAt: null,
        pickedBase: null,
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
          ...answer.pair,
        },
      ],
    ),
  );
}

/** Makes Git fail to say where a branch began, until the returned function is called. */
const withoutMergeBase = () => withFailingGit("merge-base");

/** Makes Git fail at each call whose arguments hold `word`, until the returned function is called. */
async function withFailingGit(word: string): Promise<() => void> {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const programs = await mkdtemp(resolve(tmpdir(), "lervo-decision-git-"));
  const path = process.env.PATH;
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(programs, { recursive: true, force: true });
  });
  const script = `#!/bin/sh\ncase "$*" in *"${word}"*) exit 7;; esac\nexec '${real}' "$@"\n`;
  await writeFile(resolve(programs, "git"), script);
  await chmod(resolve(programs, "git"), 0o755);
  vi.stubEnv("PATH", `${programs}:${path}`);
  return () => void vi.stubEnv("PATH", path);
}

const requests = (root: string) => inStore(root, (store) => store.requests());
const before = (root: string, command: string, limits: { limitMs?: number } = { limitMs }) =>
  decisionContextBeforeAction({
    workingDirectory: root,
    calls: knowledgeReading("claude")!.toolCalls("Bash", { command }, root),
    now,
    ...limits,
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

describe("asking for a comparison at a commit (ADR-0930)", () => {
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
    expect(openDecisionComparisonStore(hooked.root, "existing", { now })).toBeNull();
  });

  it("leaves no store behind for a commit without a decision record", async () => {
    const { root, git, write } = await checkout();
    await rm(resolve(root, NEWER));
    await write("docs/notes.md", "# Notes\n");
    git("add", "-A");
    expect(
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs }),
    ).toBeNull();
    expect(openDecisionComparisonStore(root, "existing", { now })).toBeNull();
  });

  it("asks nothing about a record that a merge of the default branch brought in", async () => {
    const { root, git, write } = await checkout();
    const third = "docs/decisions/0003-other.md";
    await rm(resolve(root, NEWER));
    git("switch", "-q", "-c", "mine");
    await write("docs/notes.md", "# Notes\n");
    git("add", "-A");
    git("commit", "-q", "-m", "docs: notes");
    git("switch", "-q", "main");
    await write(NEWER, newer);
    await write(OLDER, older.replace("ten", "nine"));
    git("add", "-A");
    git("commit", "-q", "-m", "docs: limit the wait");
    git("switch", "-q", "mine");
    git("merge", "-q", "--no-commit", "--no-ff", "main");
    const ask = () =>
      requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
    expect(await ask()).toBeNull();
    expect(openDecisionComparisonStore(root, "existing", { now })).toBeNull();
    // What the merge commit itself decides is still this checkout's own.
    await write(third, other);
    await write(OLDER, older.replace("ten", "eight"));
    git("add", "-A");
    expect(await ask()).toBeNull();
    expect(requests(root).map(({ path }) => path)).toEqual([OLDER, third]);
  });

  it("says so when it could not ask, and does not hold the commit", async () => {
    const { root, git, write } = await checkout();
    git("add", "-A");
    await write(".lervo/state/decision-comparisons.sqlite/blocked", "");
    expect(
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs }),
    ).toContain("[decision_comparison_not_requested]");
  });
});

describe("telling the agent that wrote the decision (ADR-0930)", () => {
  it("shows a difference at one Stop, and again before every push and merge", async () => {
    const { root, git } = await checkout();
    const stop = () => decisionDifferencesAtStop({ workingDirectory: root, now, limitMs });
    expect(await stop()).toBeNull();
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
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

  it.each([
    ["the record was too long", { reason: "record_too_long" }],
    ["older records were left out", { leftOut: 1 }],
    ["a pair got no usable answer", { pair: { state: "unknown", why: "no quote" } }],
  ] as const)("says at Stop, push, and merge that it is unknown when %s", async (_, answer) => {
    const { root, git } = await checkout();
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
    answerDiffers(root, { pair: { state: "same" }, ...answer });
    const stop = () => decisionDifferencesAtStop({ workingDirectory: root, now, limitMs });
    expect(await stop()).toContain("[decision_comparison_unknown]");
    expect(await stop()).toBeNull();
    for (const action of ["git push origin main", "gh pr merge 1 --merge"])
      expect(await before(root, action)).toContain("[decision_comparison_unknown]");
    expect((await command(root)).out).toContain("0 undeclared differences, 1 unknown");
  });

  it("waits for a store another process holds no longer than its own limit", async () => {
    const { root, git } = await checkout();
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now });
    answerDiffers(root);
    const holder = new DatabaseSync(resolve(root, ".lervo/state/decision-comparisons.sqlite"));
    onTestFinished(() => holder.close());
    holder.exec("BEGIN EXCLUSIVE");
    limitedTo({ decisionRead: 500, decisionRequest: 1_000 });
    const timed = async (use: () => Promise<string | null>) => {
      const started = performance.now();
      const text = await use();
      return { text, waited: performance.now() - started };
    };
    const stop = await timed(() => decisionDifferencesAtStop({ workingDirectory: root, now }));
    const push = await timed(() => before(root, "git push origin main", {}));
    const commit = await timed(() =>
      requestDecisionComparisons({ workingDirectory: root, scope: "staged", now }),
    );
    expect(push.text).toContain("[decision_comparison_unreadable]");
    expect(commit.text).toContain("[decision_comparison_not_requested]");
    // The store's own limit is five seconds; the rest of each step is Git on a busy machine.
    for (const { waited } of [stop, push, commit]) expect(waited).toBeLessThan(4_000);
    holder.exec("ROLLBACK");
    // Nothing was marked told while the store could not be written.
    expect(await decisionDifferencesAtStop({ workingDirectory: root, now })).toContain(NEWER);
  });

  it("says that the state is unknown when the store cannot be read", async () => {
    const { root, write } = await checkout();
    await write(".lervo/state/decision-comparisons.sqlite/blocked", "");
    expect(await before(root, "git push origin main")).toContain(
      "[decision_comparison_unreadable]",
    );
    expect(await decisionDifferencesAtStop({ workingDirectory: root, now, limitMs })).toBeNull();
  });
});

describe("after the store was started again (ADR-0930)", () => {
  const RESTARTED = "[decision_comparison_restarted]";
  const WAITING = `Not compared with older decision records yet: ${NEWER}`;
  const breakStore = (root: string) =>
    writeFile(
      resolve(root, ".lervo/state/decision-comparisons.sqlite"),
      "not a database ".repeat(200),
    );
  const stop = (root: string) =>
    decisionDifferencesAtStop({ workingDirectory: root, now, limitMs });

  /** A branch whose decision was compared and found different, committed or only staged. */
  async function lost(state: "committed" | "staged") {
    const made = await checkout();
    made.git("switch", "-q", "-c", "limit");
    made.git("add", "-A");
    await requestDecisionComparisons({
      workingDirectory: made.root,
      scope: "staged",
      now,
      limitMs,
    });
    if (state === "committed") made.git("commit", "-q", "-m", "docs: limit");
    answerDiffers(made.root);
    expect(await stop(made.root)).toContain("decides differently");
    await breakStore(made.root);
    return made;
  }

  it.each(["committed", "staged"] as const)(
    "says at Stop, push, merge, and in the command that a %s record is not known to be compared",
    async (state) => {
      const { root } = await lost(state);
      for (const action of ["git push origin limit", "gh pr merge 1 --merge", "git push"]) {
        const said = await before(root, action);
        expect(said).toContain(WAITING);
        expect(said).toContain(RESTARTED);
      }
      const stopped = await stop(root);
      expect(stopped).toContain(WAITING);
      expect(stopped).toContain(RESTARTED);
      expect(await stop(root)).toBeNull();
      expect((await command(root)).out).toContain(NEWER);
      expect(requests(root)).toMatchObject([{ checkout: root, path: NEWER }]);
      // The answer returns, and the restart no longer explains a silence.
      answerDiffers(root, { pair: { state: "same" } });
      expect(await before(root, "git push origin limit")).toBeNull();
    },
  );

  it("says it at the first Stop too, before any push", async () => {
    const { root } = await lost("committed");
    expect(await stop(root)).toContain(RESTARTED);
  });

  it.each(["committed", "amended"] as const)(
    "says it when the first step after the break is a commit after the record was %s",
    async (step) => {
      const { root, git, write } = await lost("committed");
      if (step === "committed") await write("docs/decisions/0003-other.md", other);
      else await write(NEWER, newer.replace("one minute", "two minutes"));
      git("add", "-A");
      expect(
        await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs }),
      ).toBeNull();
      git("commit", "-q", "-m", "docs: next");
      expect(requests(root).find(({ path }) => path === NEWER)?.blob).toBe(
        git("rev-parse", `HEAD:${NEWER}`),
      );
      expect(await before(root, "git push origin limit")).toContain(RESTARTED);
      const stopped = await stop(root);
      expect(stopped).toContain(NEWER);
      expect(stopped).toContain(RESTARTED);
      expect(await stop(root)).toBeNull();
    },
  );

  it.each(["committed", "amended"] as const)(
    "says it when that commit could not list the records, after the record was %s",
    async (step) => {
      const { root, git, write } = await lost("committed");
      if (step === "committed") await write("docs/decisions/0003-other.md", other);
      else await write(NEWER, newer.replace("one minute", "two minutes"));
      git("add", "-A");
      const listed = await withoutMergeBase();
      expect(
        await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs }),
      ).toBeNull();
      // The commit's own record is asked about; what it could not list waits for the next step.
      expect(requests(root)).toMatchObject([
        { path: step === "committed" ? "docs/decisions/0003-other.md" : NEWER },
      ]);
      listed();
      git("commit", "-q", "-m", "docs: next");
      const stopped = await stop(root);
      expect(stopped).toContain(NEWER);
      expect(stopped).toContain(RESTARTED);
      expect(await stop(root)).toBeNull();
      expect(await before(root, "git push origin limit")).toContain(RESTARTED);
    },
  );

  it("asks again for the lost records when Git removed the commit an unlisted one stood on", async () => {
    const { root, git, write } = await lost("committed");
    await write("docs/decisions/0003-other.md", other);
    git("add", "-A");
    const listed = await withoutMergeBase();
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
    listed();
    const noted = git("rev-parse", "HEAD");
    git("commit", "-q", "--amend", "-m", "docs: both");
    git("reflog", "expire", "--expire=now", "--all");
    git("gc", "-q", "--prune=now");
    expect(() => git("cat-file", "-e", noted)).toThrow();
    // While Git cannot say whether it has the commit, the records stay unread.
    const answered = await withFailingGit("cat-file -e");
    expect(await before(root, "git push origin limit")).toContain("[decision_comparison_unlisted]");
    answered();
    const said = await before(root, "git push origin limit");
    expect(said).toContain(NEWER);
    expect(said).toContain(RESTARTED);
    expect(said).not.toContain("[decision_comparison_unlisted]");
    expect(requests(root).map(({ path }) => path)).toContain(NEWER);
  });

  it("fails the push that meets a damaged table, and says the restart at the next one", async () => {
    const { root } = await lost("committed");
    // Restarted by this push; then every page behind the list of tables is damaged.
    await before(root, "git push origin limit");
    const path = resolve(root, ".lervo/state/decision-comparisons.sqlite");
    const database = new DatabaseSync(path);
    database.exec("DELETE FROM restart");
    const { page_size: pageSize } = database.prepare("PRAGMA page_size").get() as {
      page_size: number;
    };
    database.close();
    await writeFile(path, (await readFile(path)).fill(0x5a, pageSize));
    // A directory in the lock's place stops the restart; the push names what stopped it.
    const lock = `${path}.restart-lock`;
    await rm(lock, { force: true });
    await mkdir(lock);
    const stopped = await before(root, "git push origin limit");
    expect(stopped).toContain("[decision_comparison_unreadable]");
    expect(stopped).toContain(
      `[decision_comparison_restart_failed]: sqlite_path_not_regular_file: '${lock}' is not a regular file; move it away and try again.`,
    );
    expect(stopped).not.toContain("..");
    await rm(lock, { recursive: true });
    const met = await before(root, "git push origin limit");
    expect(met).toContain("[decision_comparison_unreadable]");
    expect(met).not.toContain(RESTARTED);
    expect(met).not.toContain("decision_comparison_restart_failed");
    const next = await before(root, "git push origin limit");
    expect(next).toContain(WAITING);
    expect(next).toContain(RESTARTED);
  });

  it.each(["listed", "could not list"])(
    "does not say it about a record first asked about after the break, by a commit that %s them",
    async (step) => {
      const { root, git } = await lost("committed");
      git("switch", "-q", "main");
      git("switch", "-q", "-c", "other");
      await writeFile(resolve(root, "docs/decisions/0003-other.md"), other);
      git("add", "-A");
      const listed = step === "listed" ? () => undefined : await withoutMergeBase();
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
      listed();
      git("commit", "-q", "-m", "docs: other");
      const said = await before(root, "git push origin other");
      expect(said).toContain("0003-other.md");
      expect(said).not.toContain(RESTARTED);
      expect(await stop(root)).toBeNull();
    },
  );

  it("does not say it about one when Git could not read, for one step, the commit an unlisted one stood on", async () => {
    const { root, git } = await lost("committed");
    git("switch", "-q", "main");
    git("switch", "-q", "-c", "other");
    const noted = git("rev-parse", "HEAD");
    await writeFile(resolve(root, "docs/decisions/0003-other.md"), other);
    git("add", "-A");
    const listed = await withoutMergeBase();
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
    listed();
    git("commit", "-q", "-m", "docs: other");
    const base = git("merge-base", "main", "HEAD");
    const read = await withFailingGit(`${base} ${noted} --`);
    expect(await before(root, "git push origin other")).toContain("[decision_comparison_unlisted]");
    read();
    const said = await before(root, "git push origin other");
    expect(said).toContain("0003-other.md");
    expect(said).not.toContain(RESTARTED);
  });

  it("asks again for the staged bytes of a record edited since", async () => {
    const { root, git, write } = await lost("staged");
    const staged = git("rev-parse", `:${NEWER}`);
    await write(NEWER, `${newer}\nLater.\n`);
    await before(root, "git push origin limit");
    expect(requests(root)).toMatchObject([{ path: NEWER, blob: staged }]);
  });

  it("asks about nothing by itself while no restart happened", async () => {
    const { root, git } = await checkout();
    inStore(root, () => undefined);
    git("add", "-A");
    expect(await before(root, "git push origin main")).toBeNull();
    expect(await stop(root)).toBeNull();
    expect(requests(root)).toEqual([]);
  });

  it("shows what is known where Git cannot compare the checkout with the default branch", async () => {
    const { root, git } = await lost("committed");
    git("switch", "-q", "--orphan", "alone");
    git("checkout", "-q", "limit", "--", "docs", ".lervo");
    git("commit", "-q", "-m", "docs: root");
    const unlisted = "[decision_comparison_unlisted]";
    expect(await stop(root)).toBeNull();
    const first = await before(root, "git push origin alone");
    expect(first).toContain(unlisted);
    expect(first).toContain(RESTARTED);
    // A commit in the same place still asks, and its answer is shown.
    git("rm", "-q", "--cached", NEWER);
    git("commit", "-q", "-m", "docs: without");
    git("add", NEWER);
    expect(
      await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs }),
    ).toBeNull();
    expect(requests(root)).toMatchObject([{ path: NEWER }]);
    answerDiffers(root);
    expect(await stop(root)).toContain(`${NEWER} decides differently from ${OLDER}`);
    const answered = await before(root, "git push origin alone");
    expect(answered).toContain(`${NEWER} decides differently from ${OLDER}`);
    expect(answered).toContain(unlisted);
    expect((await command(root)).out).toContain(unlisted);
  });

  it("stays quiet in a checkout that has no decision record of its own", async () => {
    const { root, git } = await lost("committed");
    git("switch", "-q", "main");
    expect(await stop(root)).toBeNull();
    expect(await before(root, "git push origin main")).toBeNull();
  });
});

describe("lervo knowledge decisions (ADR-0930)", () => {
  it("lists a difference until it is kept with a reason", async () => {
    const { root, git } = await checkout();
    expect((await command(root)).out).toContain("has compared no decision record");
    git("add", "-A");
    await requestDecisionComparisons({ workingDirectory: root, scope: "staged", now, limitMs });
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
