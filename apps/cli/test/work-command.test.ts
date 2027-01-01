import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";

import {
  openKnowledgeStoreStorage,
  openProjectStorage,
  type ProjectStorage,
} from "@lervo/project-storage";
import {
  answeredKey,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  ownerStopped,
  ownerWrote,
  retireParty,
  sha256,
  waitForBackground,
  type WorkAgent,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import {
  capturePlanItem,
  moveWork,
  readAgentMemory,
  readWorkLedger,
  recordAgentMemory,
  recordWorkCalled,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { markMemoryShown } from "../src/agent-memory-seen.js";
import { runPlanCommand } from "../src/plan-command.js";
import { branchRefs, callerOfWork } from "../src/work-caller.js";
import { runWorkCommand } from "../src/work-command.js";
import { standsText } from "../src/work-command-text.js";
import { checkLearnedFirst } from "../src/work-learned-command.js";
import type { StartRunner } from "../src/work-wait.js";
import { readJson, requestPath, type HandedRunRequest } from "../src/work-wait-files.js";
import { writeHandedRunEnd } from "../src/work-wait-end.js";
import { runHandedProgram } from "../src/work-wait-runner.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";
import { ownWorkText } from "../src/work-command-text.js";
import { keptWordsFor } from "../src/work-move-words.js";
import { problemsOf } from "../src/work-problem-reason.js";
import { WorkOffers, workOffersDirectory } from "../src/work-turn-offers.js";
import {
  KEPT_EXCHANGES,
  keepWorkWords,
  persistWorkWords,
  readWorkWords,
  wordsFile,
  workWordsDirectory,
} from "../src/work-words-store.js";
import { ownWork } from "../src/work-own-records.js";
import { readInstalledRuns } from "../src/work-installed-runs.js";
import {
  caller,
  CONVERSATION,
  io,
  launchSession,
  memory,
  repository,
  sessionStateDirectory,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

/** When set, runs once just before Git is next asked what merges land, as another command would. */
const beforeLanded = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null }));
vi.mock("../src/work-landed.js", async (original) => {
  const actual = await original<typeof import("../src/work-landed.js")>();
  return {
    ...actual,
    landedBy: async (...args: Parameters<typeof actual.landedBy>) => {
      const run = beforeLanded.run;
      beforeLanded.run = null;
      await run?.();
      return actual.landedBy(...args);
    },
  };
});

// The check a lesson gets before the change, wrapped so a test can write between it and the write.
vi.mock("../src/work-learned-command.js", async (original) => {
  const actual = await original<typeof import("../src/work-learned-command.js")>();
  return { ...actual, checkLearnedFirst: vi.fn(actual.checkLearnedFirst) };
});

const execute = promisify(execFile);
const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);
/** The record of the owner's message, which the owner's turn is for. */
const ROOT = `pli_${"1".repeat(24)}`;

interface Answer {
  code: number;
  problems?: unknown[];
  record?: WorkRecord;
  changed?: boolean;
  error?: { code: string; message: string; involves?: string[] };
  text: string;
}

async function setup() {
  const { root, juno, orin, commit } = await repository(22);
  const store = async <T>(read: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return read(storage);
    } finally {
      await storage.close();
    }
  };
  const run = async (agentId: string, ...args: string[]): Promise<Answer> => {
    const session = io(root);
    const code = await runWorkCommand(
      [...(await withOrigin(withLearned(args), root, caller(agentId))), "--json"],
      session.value,
      caller(agentId),
    );
    const text = session.stdout.join("") + session.stderr.join("");
    const output = session.stdout.join("");
    return { code, text, ...(output === "" ? {} : (JSON.parse(output) as object)) };
  };
  const git = async (...args: string[]) =>
    (
      await execute("git", [
        "-C",
        root,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@lervo.invalid",
        ...args,
      ])
    ).stdout.trim();
  return {
    root,
    juno,
    orin,
    commit,
    store,
    run,
    git,
    /** The owner writes to the agent, which starts its turn for that record. */
    owner: (agentId: string) =>
      store((storage) =>
        moveWork(
          storage,
          (ledger) =>
            ownerWrote(ledger, {
              agent: party(agentId),
              itemId: `pli_${"1".repeat(24)}`,
              title: "The owner's message",
              startsTurn: true,
              now: new Date().toISOString(),
            }),
          { now: new Date().toISOString(), providerSessionDigest: digest(agentId) },
        ),
      ),
    /** The agent's turn for a record begins. */
    turn: (agentId: string, record: WorkRecord) =>
      store((storage) =>
        recordWorkCalled(storage, record, {
          now: new Date().toISOString(),
          providerSessionDigest: digest(agentId),
        }),
      ),
    committed: async (text: string) => {
      await writeFile(resolve(root, "work.txt"), text);
      await git("add", ".");
      await git("commit", "-q", "-m", text);
      return git("rev-parse", "HEAD");
    },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Work of Juno's, which the owner asked for, given to Orin; Orin's turn for it runs. */
async function given(at: Setup, ...extra: string[]): Promise<WorkRecord> {
  await at.owner(at.juno);
  const assigned = await at.run(
    at.juno,
    "assign",
    "--to",
    at.orin,
    "--title",
    "Write the parser",
    "--done-when",
    "Its tests pass",
    "--parent",
    ROOT,
    ...extra,
  );
  expect(assigned.code, assigned.text).toBe(0);
  await at.turn(at.orin, assigned.record!);
  return assigned.record!;
}

interface Own {
  git(...args: string[]): Promise<string>;
  /** A commit in the worker's own worktree. */
  commit(text: string): Promise<string>;
  /** A commit someone else made, in the main checkout. */
  others(text: string): Promise<string>;
}

/** A setup whose agents have a worktree to commit in, removed at the end. */
async function inWorktree(use: (at: Setup, own: Own) => Promise<void>): Promise<void> {
  const at = await setup();
  const worktree = resolve(at.root, "..", `${basename(at.root)}-own`);
  await at.git("worktree", "add", "-q", "-b", "lervo/session-fixture", worktree);
  const git = async (...args: string[]) => {
    const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
    return (await execute("git", ["-C", worktree, ...who, ...args])).stdout.trim();
  };
  try {
    await use(at, {
      git,
      others: at.committed,
      commit: async (text) => {
        await writeFile(resolve(worktree, "own.txt"), text);
        await git("add", ".");
        await git("commit", "-q", "-m", text);
        return git("rev-parse", "HEAD");
      },
    });
  } finally {
    await rm(worktree, { recursive: true, force: true });
  }
}

/** Orin gives a commit, and Juno sends it back; whose move it is then. */
function giver(at: Setup, record: WorkRecord) {
  return async (commit: string) => {
    const done = await at.run(at.orin, "done", record.itemId, "--commit", commit);
    expect(done.code, done.text).toBe(0);
    const back = await at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
    expect(back.code, back.text).toBe(0);
    return back.record!.with;
  };
}

/** What a worker may give again that holds nothing new. */
const NOTHING_NEW: readonly [string, (own: Own) => Promise<string>][] = [
  ["an earlier commit", async ({ git }: Own) => git("rev-parse", "HEAD~1")],
  [
    "an empty commit",
    async ({ git }: Own) => {
      await git("commit", "-q", "--allow-empty", "-m", "empty");
      return git("rev-parse", "HEAD");
    },
  ],
  [
    "the same files in a reworded commit",
    async ({ git }: Own) => {
      await git("commit", "-q", "--amend", "-m", "reworded");
      return git("rev-parse", "HEAD");
    },
  ],
  [
    "a change taken back and made again",
    async ({ git, commit }: Own) => {
      await git("revert", "--no-edit", "HEAD");
      return commit("second");
    },
  ],
  ["another's commit", async ({ others }: Own) => others("theirs")],
  ["another's older commit", async ({ git }: Own) => git("rev-parse", "main")],
  [
    "a merge of another's work",
    async ({ git, others }: Own) => {
      await others("theirs");
      await git("merge", "-q", "--no-edit", "main");
      return git("rev-parse", "HEAD");
    },
  ],
];

describe("lervo work (ADR-0700)", () => {
  it("assigns under the record it names, and shows the same request instead of a second one", async () => {
    const at = await setup();
    const record = await given(at);
    expect(record).toMatchObject({
      title: "Write the parser",
      doneWhen: "Its tests pass",
      requester: party(at.juno),
      worker: party(at.orin),
      with: party(at.orin),
      parentId: `pli_${"1".repeat(24)}`,
    });
    const again = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Write the parser",
      "--done-when",
      "Its tests pass",
      "--parent",
      ROOT,
    );
    expect(again).toMatchObject({ code: 0, changed: false, record: { itemId: record.itemId } });
    const nearly = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Write the parser.",
      "--done-when",
      "Its tests pass",
      "--parent",
      ROOT,
    );
    expect(nearly.record?.itemId).not.toBe(record.itemId);
  });

  // ADR-0851: a run for a check the worker's role does not name is evidence for nothing. No role
  // source names an installed_app check yet (ADR-0846 decision 6).
  it("runs nothing and records nothing for `installed` naming a check the worker's role does not name", async () => {
    const at = await setup();
    const record = await given(at);
    const entry = process.env.LERVO_CLI_ENTRY;
    delete process.env.LERVO_CLI_ENTRY;
    try {
      const session = io(at.root);
      const code = await runWorkCommand(
        ["installed", record.itemId, "--check", "core.installed-run", "--", "--version"],
        session.value,
        caller(at.orin),
      );
      expect(code).toBe(1);
      expect(session.stdout.join("")).toBe("");
      expect(session.stderr.join("")).toContain("work_installed_check_unknown");
    } finally {
      if (entry !== undefined) process.env.LERVO_CLI_ENTRY = entry;
    }
    const runs = await readInstalledRuns(at.root, record.itemId);
    expect(runs).toEqual({ runs: [], skipped: 0 });
  });

  it("gives unrelated work in a turn as work of its own, so the turn's record still ends (case 2)", async () => {
    const at = await setup();
    // Orin's turn is for merging #995, which Juno gave it.
    const merge = await given(at);
    const hired = io(at.root);
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
    const haru = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    const unrelated = async (title: string) => {
      const given = await at.run(
        at.orin,
        "assign",
        "--to",
        haru,
        "--title",
        title,
        "--done-when",
        "d",
      );
      expect(given.code, given.text).toBe(0);
      return given.record!;
    };
    expect(await unrelated("main breaks a session-host test")).toMatchObject({
      parentId: null,
      requester: party(at.orin),
    });
    expect((await unrelated("#998 conflicts with main")).parentId).toBeNull();
    const done = await at.run(at.orin, "done", "--learned", "none");
    expect(done, done.text).toMatchObject({
      code: 0,
      record: { itemId: merge.itemId, with: party(at.juno) },
    });
  });

  it("refuses to assign upward, under another's record, and to an agent it does not know", async () => {
    const at = await setup();
    const words = ["--title", "t", "--done-when", "d"];
    const record = await given(at);
    const upward = await at.run(
      at.orin,
      "assign",
      "--to",
      at.juno,
      ...words,
      "--parent",
      record.itemId,
    );
    expect(upward).toMatchObject({ code: 1, error: { code: "work_upward" } });
    expect(upward.error?.message).toContain("lervo work ask --question <text>");
    const others = await at.run(at.orin, "assign", "--to", at.orin, ...words, "--parent", ROOT);
    expect(others).toMatchObject({
      code: 1,
      error: { code: "work_parent_not_yours", involves: [] },
    });
    const malformed = await at.run(at.orin, "assign", "--to", at.juno, ...words, "--parent", "x");
    expect(malformed.code).toBe(1);
    expect(malformed.text).toContain("--parent, --after, and --reviews take the ID of work.");
    const unknown = await at.run(at.juno, "assign", "--to", `agt_${"0".repeat(24)}`, ...words);
    expect(unknown).toMatchObject({ code: 1, error: { code: "work_worker_unknown" } });
    const elsewhere = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      "--in",
      `wsp_${"e".repeat(24)}`,
      ...words,
    );
    expect(elsewhere).toMatchObject({ code: 1, error: { code: "work_conversation_unknown" } });
  });

  it("gives a result with a real commit only, and a review only with its verdict", async () => {
    const at = await setup();
    const record = await given(at);
    const made = await at.committed("one");
    const unknown = await at.run(at.orin, "done", "--commit", "f".repeat(40));
    expect(unknown).toMatchObject({ code: 1, error: { code: "work_commit_unknown" } });
    const branch = await at.run(at.orin, "done", "--commit", made, "--branch", "elsewhere");
    expect(branch).toMatchObject({ code: 1, error: { code: "work_branch_without_commit" } });
    const done = await at.run(at.orin, "done", "--commit", made.slice(0, 9), "--branch", "main");
    expect(done, done.text).toMatchObject({
      code: 0,
      record: {
        itemId: record.itemId,
        with: party(at.juno),
        result: { commit: made, branch: "main", verdict: null },
      },
    });
  });

  it("takes a merge that is on the remote's main though local main lags behind (pli_5bec6f94)", async () => {
    const at = await setup();
    const record = await given(at);
    await at.committed("base");
    const merged = await at.committed("merged on the remote");
    // The remote's main holds the merge; this checkout's main is one behind it.
    await at.git("update-ref", "refs/remotes/origin/main", merged);
    await at.git("reset", "-q", "--hard", "HEAD~1");
    expect(
      await at.run(at.orin, "done", "--commit", merged, "--branch", "elsewhere"),
    ).toMatchObject({
      code: 1,
      error: { code: "work_branch_without_commit" },
    });
    expect(await at.run(at.orin, "done", "--commit", merged, "--branch", "main")).toMatchObject({
      code: 0,
      record: { itemId: record.itemId, result: { commit: merged, branch: "main" } },
    });
    // A remote branch named in full is read as the remote's copy.
    expect(branchRefs("origin/main")).toContain("refs/remotes/origin/main");
  });

  it("says to fetch when the remote's copy is older than the merge it is asked about", async () => {
    const at = await setup();
    await given(at);
    const base = await at.committed("base");
    const merged = await at.committed("merged with gh, not fetched yet");
    // The remote's copy was fetched before the merge; local main has moved off it too.
    await at.git("update-ref", "refs/remotes/origin/main", base);
    await at.git("reset", "-q", "--hard", "HEAD~1");
    const stale = await at.run(at.orin, "done", "--commit", merged, "--branch", "main");
    expect(stale).toMatchObject({
      code: 1,
      error: {
        code: "work_branch_without_commit",
        message: expect.stringContaining("run `git fetch origin main` and try again"),
      },
    });
    // A branch without a remote copy has nothing to fetch, so nothing is suggested.
    const elsewhere = await at.run(at.orin, "done", "--commit", merged, "--branch", "elsewhere");
    expect(elsewhere).toMatchObject({ code: 1, error: { code: "work_branch_without_commit" } });
    expect(JSON.stringify(elsewhere)).not.toContain("git fetch");
  });

  it("ties an approval to the commit the reviewer names", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const own = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      "--title",
      "Write it",
      "--done-when",
      "It is written",
    );
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Review it",
      "--done-when",
      "A verdict",
      "--reviews",
      own.record!.itemId,
      "--parent",
      ROOT,
    );
    expect(review.code, review.text).toBe(0);
    const made = await at.committed("reviewed");
    await at.turn(at.juno, own.record!);
    const early = await at.run(at.juno, "done", "--commit", made);
    expect(early).toMatchObject({
      code: 1,
      error: { code: "work_not_approved", involves: [review.record!.itemId] },
    });
    // pli_b62c4560: the refusal names the reviewer that holds it, and what it said.
    expect(early.error!.message).toContain(
      `${at.orin} has not given a verdict on review ${review.record!.itemId} yet.`,
    );
    await at.turn(at.orin, review.record!);
    const silent = await at.run(at.orin, "done", "--commit", made);
    expect(silent).toMatchObject({ code: 1, error: { code: "work_verdict_needed" } });
    const both = await at.run(at.orin, "done", "--approve", "--problem", "Not yet");
    expect(both.code).toBe(1);
    expect((await at.run(at.orin, "done", "--approve", "--commit", made)).code).toBe(0);
    const other = await at.committed("not reviewed");
    const unreviewed = await at.run(at.juno, "done", "--commit", other);
    expect(unreviewed).toMatchObject({
      error: {
        code: "work_not_approved",
        holding: [{ itemId: review.record!.itemId, holds: "other", commit: made, with: null }],
      },
    });
    expect(unreviewed.error!.message).toContain(
      `${at.orin} last approved ${made}, not this commit (review ${review.record!.itemId}).`,
    );
    expect(await at.run(at.juno, "done", "--commit", made)).toMatchObject({
      code: 0,
      record: { state: "done" },
    });
    // ADR-0726: the record already holds the result and its approval, so neither writes memory;
    // a lesson comes only from what the agent says it learned (`--learned none` here).
    const memory = await openKnowledgeStoreStorage(at.root);
    try {
      expect((await readAgentMemory(memory, at.juno)).entries).toEqual([]);
      expect((await readAgentMemory(memory, at.orin)).entries).toEqual([]);
    } finally {
      await memory.close();
    }
  });

  // pli_58e7f215: two problems in one turn sent both workers the same unrelated words.
  it("keeps a problem's reason with each record its move sends back, and refuses one without", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const own = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      "--title",
      "Write it",
      "--done-when",
      "It is written",
    );
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Review it",
      "--done-when",
      "A verdict",
      "--reviews",
      own.record!.itemId,
      "--parent",
      ROOT,
    );
    expect(review.code, review.text).toBe(0);
    await at.turn(at.orin, review.record!);
    for (const bare of [["--problem"], ["--problem", "  "], ["--problem", "x".repeat(8_001)]])
      expect(await at.run(at.orin, "done", ...bare)).toMatchObject({
        code: 1,
        error: { code: "work_usage" },
      });
    // `--problem --learned` would take the option as the reason: parseArgs refuses it.
    expect(await at.run(at.orin, "done", "--problem", "--learned", "none")).toMatchObject({
      error: { code: "work_usage" },
    });
    const reason = "R4: the parser drops the last line; keep it and add a test.";
    const problem = await at.run(at.orin, "done", "--problem", `  ${reason}\n`);
    expect(problem.code, problem.text).toBe(0);
    const ledger = await at.store((storage) => readWorkLedger(storage));
    const sentBack = [...ledger.causes]
      .filter(([, cause]) => cause === "problem")
      .map(([itemId]) => itemId);
    expect(sentBack).toContain(ROOT);
    const directory = workWordsDirectory(caller(at.orin));
    for (const itemId of new Set([review.record!.itemId, ...sentBack]))
      expect((await readWorkWords(itemId, directory)).filter(({ reason }) => reason)).toEqual([
        {
          revision: ledger.records.get(itemId)!.revision,
          cause: "problem",
          by: { agentId: at.orin, workspaceId: party(at.orin).workspaceId },
          at: ledger.changedAt.get(itemId),
          text: reason,
          reason: true,
        },
      ]);
    // The turn's own words, kept at the same revision when it ends, sit beside the reason.
    await persistWorkWords(directory)({
      ledger,
      agent: party(at.orin),
      itemIds: [review.record!.itemId],
      text: "#1383 has a new head; I review it when it comes back.",
    });
    const kept = await readWorkWords(review.record!.itemId, directory);
    expect(
      kept
        .filter(({ message }) => message !== true)
        .map(({ text, reason: given }) => [text, given]),
    ).toEqual([
      [reason, true],
      ["#1383 has a new head; I review it when it comes back.", undefined],
    ]);
  });

  // pli_dddb9e67: only the room's turn call read a kept reason, so after a compaction the worker's
  // list said its record was its move with no word of the problem that made it so.
  it("lists each problem standing on the caller's move with its kept reason", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const verdict = ["--title", "Review it", "--done-when", "A verdict", "--parent", ROOT];
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      ...verdict,
      "--reviews",
      own.record!.itemId,
    );
    expect(review.code, review.text).toBe(0);
    await at.turn(at.orin, review.record!);
    const reason = "R4: the parser drops the last line; keep it and add a test.";
    expect((await at.run(at.orin, "done", "--problem", reason)).code).toBe(0);
    const directory = workWordsDirectory(caller(at.juno));
    // The list reads the words where the command's own environment keeps them, not the process's.
    const text = async () => {
      const session = io(at.root);
      vi.stubEnv("LERVO_USER_STATE_DIRECTORY", resolve(at.root, "another-host"));
      try {
        expect(await runWorkCommand(["list"], session.value, caller(at.juno))).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }
      return session.stdout.join("");
    };
    const found = `${at.orin} found a problem:\n  ${reason}`;
    expect(await text()).toBe(
      [
        "Your move:",
        `- ${ROOT} "The owner's message": yours to do; ${found}`,
        `- ${own.record!.itemId} "Write it": yours to do`,
        `- ${review.record!.itemId} "Review it": a result to take or send back; ${found}`,
        "",
      ].join("\n"),
    );
    const standing = (itemId: string) => ({
      itemId,
      reasons: [{ by: party(at.orin), text: reason, cause: "problem" }],
      lost: [],
    });
    expect(await at.run(at.juno, "list")).toMatchObject({
      problems: [standing(ROOT), standing(review.record!.itemId)],
    });
    // A problem whose reason this host lost says so, instead of passing as a move with none.
    await rm(resolve(directory, `${ROOT}.json`));
    expect(await text()).toContain(
      `- ${ROOT} "The owner's message": yours to do; ${at.orin} found a problem; its reason was not kept on this host\n`,
    );
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: ROOT,
      reasons: [],
      lost: [party(at.orin)],
    });
    // So does the review, whose own change is the verdict, not a call for the problem.
    await rm(resolve(directory, `${review.record!.itemId}.json`));
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: review.record!.itemId,
      reasons: [],
      lost: [party(at.orin)],
    });
  });

  // Orin, #1588: the list's floor was the revision before the last call, so of two problems given
  // before the worker's next turn it showed only the later one, while the call carried both.
  it("lists every problem given since the caller last answered the record, before and after its call", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const review = (name: string) =>
      at.run(
        at.juno,
        "assign",
        "--to",
        at.orin,
        ...["--title", `Review ${name}`, "--done-when", "A verdict", "--parent", ROOT],
        ...["--reviews", own.record!.itemId],
      );
    const first = await review("one");
    const second = await review("two");
    expect([first.code, second.code]).toEqual([0, 0]);
    await at.turn(at.orin, first.record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-A: first defect")).code).toBe(0);
    await at.turn(at.orin, second.record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-B: second defect")).code).toBe(0);
    const both = ["REASON-A: first defect", "REASON-B: second defect"];
    const listed = async () => {
      const { problems } = await at.run(at.juno, "list");
      const root = (problems as { itemId: string; reasons: { text: string }[] }[]).find(
        ({ itemId }) => itemId === ROOT,
      );
      return root?.reasons.map(({ text }) => text) ?? null;
    };
    // Before the call reaches Juno: the list shows what the call will carry.
    const ledger = await at.store((storage) => readWorkLedger(storage));
    const exchanges = await readWorkWords(ROOT, workWordsDirectory(caller(at.juno)));
    const call = keptWordsFor(exchanges, ledger.called.get(ROOT) ?? 0, party(at.juno));
    expect(call.map(({ text }) => text)).toEqual(both);
    expect(await listed()).toEqual(both);
    // After it reached Juno's session, a session that lost its words still reads both.
    await at.turn(
      at.juno,
      (await at.store((storage) => readWorkLedger(storage))).records.get(ROOT)!,
    );
    expect(await listed()).toEqual(both);
  });

  // Orin, #1588: the list's floor rose with every change of the caller's, so a wait or a step given
  // under the record hid a problem the caller had not answered. Only a result given or sent back is.
  it("keeps a problem listed through moves that do not answer it, and drops it once the caller answers", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const review = await at.run(
      at.juno,
      "assign",
      "--to",
      at.orin,
      ...["--title", "Review it", "--done-when", "A verdict", "--parent", ROOT],
      ...["--reviews", own.record!.itemId],
    );
    expect(review.code, review.text).toBe(0);
    const reviewId = review.record!.itemId;
    await at.turn(at.orin, review.record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-A: first defect")).code).toBe(0);
    const ledger = () => at.store((storage) => readWorkLedger(storage));
    const listed = async () => {
      const { problems } = await at.run(at.juno, "list");
      return Object.fromEntries(
        (problems as { itemId: string; reasons: { text: string }[] }[]).map(
          ({ itemId, reasons }) => [itemId, reasons.map(({ text }) => text)],
        ),
      );
    };
    // A step given under the record and a wait on it answer nothing: the problem still stands.
    await at.turn(at.juno, (await ledger()).records.get(ROOT)!);
    const step = ["--title", "Check the fix", "--done-when", "Checked", "--parent", ROOT];
    const given = await at.run(at.juno, "assign", "--to", at.orin, ...step);
    expect(given.code, given.text).toBe(0);
    const waited = await at.run(at.juno, "wait", ROOT, "--for", own.record!.itemId);
    expect(waited.code, waited.text).toBe(0);
    expect((await ledger()).causes.get(ROOT)).toBe("waits_for");
    const first = ["REASON-A: first defect"];
    expect(await listed()).toMatchObject({ [ROOT]: first, [reviewId]: first });
    // One whose reason this host lost still says so after them, though its last change is the wait.
    const words = resolve(workWordsDirectory(caller(at.juno)), `${ROOT}.json`);
    const kept = await readFile(words);
    await rm(words);
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: ROOT,
      reasons: [],
      lost: [party(at.orin)],
    });
    await writeFile(words, kept);
    // A result sent back answers the review: the next round lists only its own problem there.
    const back = await at.run(at.juno, "return", reviewId, "--reason", "Name the line");
    expect(back.code, back.text).toBe(0);
    const answered = (await ledger()).answered.get(answeredKey(reviewId, party(at.juno)));
    expect(answered).toBe((await ledger()).records.get(reviewId)!.revision);
    expect(await listed()).not.toHaveProperty(reviewId);
    const again = await at.run(at.orin, "done", reviewId, "--problem", "REASON-B: second defect");
    expect(again.code, again.text).toBe(0);
    // Juno answers the parent only by its own result, so both rounds stay listed there.
    expect(await listed()).toMatchObject({
      [ROOT]: ["REASON-A: first defect", "REASON-B: second defect"],
      [reviewId]: ["REASON-B: second defect"],
    });
    // The first round's reason gone from the review, a problem the caller answered is not said lost.
    const directory = workWordsDirectory(caller(at.juno));
    const exchanges = await readWorkWords(reviewId, directory);
    await writeFile(
      resolve(directory, `${reviewId}.json`),
      wordsFile(
        reviewId,
        exchanges.filter(({ revision }) => revision > answered!),
      ),
    );
    expect((await readWorkWords(reviewId, directory)).length).toBeLessThan(exchanges.length);
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: reviewId,
      reasons: [{ by: party(at.orin), text: "REASON-B: second defect", cause: "problem" }],
      lost: [],
    });
  });

  // pli_d1b5974c: Juno never answers the parent itself, so a problem Orin later approved stayed on
  // its list as if it still stood.
  it("leaves out a problem its reviewer later approved, also when its reason was lost", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const review = (title: string) =>
      at.run(
        at.juno,
        "assign",
        "--to",
        at.orin,
        ...["--title", title, "--done-when", "A verdict", "--parent", ROOT],
        ...["--reviews", own.record!.itemId],
      );
    await at.turn(at.orin, (await review("Review it")).record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-A: first defect")).code).toBe(0);
    const listed = async () =>
      ((await at.run(at.juno, "list")).problems as { itemId: string; lost: unknown[] }[]).flatMap(
        ({ itemId, lost }) => (itemId === ROOT ? [lost.length] : []),
      );
    const words = resolve(workWordsDirectory(caller(at.juno)), `${ROOT}.json`);
    const lose = async (): Promise<number[]> => {
      const kept = await readFile(words);
      await rm(words);
      const lost = await listed();
      await writeFile(words, kept);
      return lost;
    };
    const again = (await review("Review the fix")).record!.itemId;
    const made = await at.committed("the fix");
    expect([await listed(), await lose()]).toEqual([[0], [1]]);
    const approved = await at.run(at.orin, "done", again, "--approve", "--commit", made);
    expect(approved.code, approved.text).toBe(0);
    expect([await listed(), await lose()]).toEqual([[], []]);
  });

  // Nari, pli_d1b5974c: with two reviews open, the older one approved a commit from before the
  // problem, and the problem left the list while the closing gate still held the work.
  it("keeps a problem on newer work listed when a review still open approves an older commit", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const review = async (title: string) => {
      const about = ["--title", title, "--done-when", "A verdict", "--parent", ROOT];
      const reviews = ["--reviews", own.record!.itemId];
      return (await at.run(at.juno, "assign", "--to", at.orin, ...about, ...reviews)).record!
        .itemId;
    };
    const verdict = async (itemId: string, commit: string, ...said: string[]) => {
      const answer = await at.run(at.orin, "done", itemId, ...said, "--commit", commit);
      expect(answer.code, answer.text).toBe(0);
    };
    const listed = async () =>
      ((await at.run(at.juno, "list")).problems as { itemId: string }[]).some(
        ({ itemId }) => itemId === ROOT,
      );
    const [older, newer] = [await review("Review it"), await review("Review the change")];
    const old = await at.committed("the first");
    const found = await at.committed("the change");
    await verdict(newer, found, "--problem", "REASON-A: first defect");
    await verdict(older, old, "--approve");
    expect(await listed()).toBe(true);
    await verdict(await review("Review the fix"), await at.committed("the fix"), "--approve");
    expect(await listed()).toBe(false);
  });

  // A reviewer's problem calls the requester's record, never its own, so a record holding the
  // caller's problem reaches it only by a later hand-over or question, among three or more agents.
  it("never says the caller's own problem was lost", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-own-problem-"));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const [juno, orin] = [party("agt_juno"), party("agt_orin")];
    const ledger = {
      ...EMPTY_WORK_LEDGER,
      problemsGiven: new Map([
        [
          ROOT,
          [
            { revision: 3, by: juno },
            { revision: 4, by: orin },
          ],
        ],
      ]),
    };
    const record = { itemId: ROOT, after: [], reviews: null } as unknown as WorkRecord;
    const neverAsked = () => Promise.reject(new Error("Git was asked"));
    expect(await problemsOf(ledger, [record], juno, neverAsked, directory)).toEqual([
      { itemId: ROOT, reasons: [], lost: [orin] },
    ]);
  });

  // Orin, #1588 (1588f): a host keeps a record's newest eight words, so turns' words kept after a
  // problem pushed its reason out, and a later problem's reason then hid that it was lost.
  it("says a problem's reason was lost beside another problem's kept reason", async () => {
    const at = await setup();
    await at.owner(at.juno);
    const ask = ["--title", "Write it", "--done-when", "It is written"];
    const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
    const review = (name: string) =>
      at.run(
        at.juno,
        "assign",
        "--to",
        at.orin,
        ...["--title", `Review ${name}`, "--done-when", "A verdict", "--parent", ROOT],
        ...["--reviews", own.record!.itemId],
      );
    const first = await review("one");
    const second = await review("two");
    await at.turn(at.orin, first.record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-A: first defect")).code).toBe(0);
    const directory = workWordsDirectory(caller(at.juno));
    // Each turn that reaches the record keeps its words there, one exchange per turn.
    const by = { agentId: at.orin, workspaceId: party(at.orin).workspaceId };
    for (let turn = 1; turn <= KEPT_EXCHANGES - 1; turn += 1)
      await keepWorkWords(
        [ROOT],
        () => ({
          revision: turn,
          cause: null,
          by,
          at: `2026-12-09T00:0${turn}:00.000Z`,
          text: `turn words ${turn}`,
        }),
        directory,
      );
    await at.turn(at.orin, second.record!);
    expect((await at.run(at.orin, "done", "--problem", "REASON-B: second defect")).code).toBe(0);
    const reasons = (await readWorkWords(ROOT, directory)).filter(({ reason }) => reason === true);
    expect(reasons.map(({ text }) => text)).toEqual(["REASON-B: second defect"]);
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: ROOT,
      reasons: [{ by: party(at.orin), text: "REASON-B: second defect", cause: "problem" }],
      lost: [party(at.orin)],
    });
    const session = io(at.root);
    expect(await runWorkCommand(["list"], session.value, caller(at.juno))).toBe(0);
    expect(session.stdout.join("")).toContain(
      [
        `- ${ROOT} "The owner's message": yours to do; ${at.orin} found a problem:`,
        "  REASON-B: second defect",
        `${at.orin} found a problem; its reason was not kept on this host`,
      ].join("\n"),
    );
    // Both lost, the list names their giver once.
    await rm(resolve(directory, `${ROOT}.json`));
    expect((await at.run(at.juno, "list")).problems).toContainEqual({
      itemId: ROOT,
      reasons: [],
      lost: [party(at.orin)],
    });
  });

  // ADR-0885: the reason reached its author once, with the call, and no later edit of the files.
  describe("the lesson of a problem verdict", () => {
    /** Juno's change on a branch, and Orin's review of it. */
    async function reviewed() {
      const at = await setup();
      await at.git("update-ref", "refs/remotes/origin/main", at.commit);
      await at.git("checkout", "-q", "-b", "feature");
      for (const name of ["parser.ts", "printer.ts"]) {
        await writeFile(resolve(at.root, name), "export {};\n");
        await at.git("add", name);
        await at.git("commit", "-q", "-m", name);
      }
      const head = await at.git("rev-parse", "HEAD");
      await at.owner(at.juno);
      const work = ["--title", "Write it", "--done-when", "It is written"];
      const own = await at.run(at.juno, "assign", "--to", at.juno, ...work);
      const review = await at.run(
        ...([at.juno, "assign", "--to", at.orin, "--title", "Review it"] as const),
        ...["--done-when", "A verdict", "--reviews", own.record!.itemId, "--parent", ROOT],
      );
      expect(review.code, review.text).toBe(0);
      await at.turn(at.orin, review.record!);
      return { at, head };
    }

    it("goes to the author alone, on the files of the whole change the reason names", async () => {
      const { at, head } = await reviewed();
      const reason = "parser.ts:4 drops the last line; keep it and add a test.";
      const problem = await at.run(at.orin, "done", "--problem", reason, "--commit", head);
      expect(problem.code, problem.text).toBe(0);
      // The head commit holds only printer.ts; the change under review holds both.
      expect(await memory(at.root, at.juno)).toMatchObject([
        {
          kind: "feedback",
          text: `Sent back at ${head.slice(0, 9)}: ${reason}`,
          scope: { paths: ["parser.ts"], actions: [] },
        },
      ]);
      expect(await memory(at.root, at.orin)).toEqual([]);
    });

    it("goes on a file the reason names outside the change", async () => {
      const { at, head } = await reviewed();
      const [outside] = (await at.git("ls-tree", "-r", "--name-only", "main")).split("\n");
      const reason = `${outside}:1 still says the old thing.`;
      const problem = await at.run(at.orin, "done", "--problem", reason, "--commit", head);
      expect(problem.code, problem.text).toBe(0);
      expect(await memory(at.root, at.juno)).toMatchObject([{ scope: { paths: [outside] } }]);
    });

    it("says that only the last commit's files count when the change cannot be compared", async () => {
      const { at, head } = await reviewed();
      await at.git("update-ref", "-d", "refs/remotes/origin/main");
      const reason = "It drops the last line.";
      const problem = await at.run(at.orin, "done", "--problem", reason, "--commit", head);
      expect(problem.code, problem.text).toBe(0);
      expect(problem.text).toContain("could not be compared with");
      expect(problem.text).toContain(`only the files of ${head} count as changed`);
      expect(await memory(at.root, at.juno)).toMatchObject([{ scope: { paths: ["printer.ts"] } }]);
    });

    it("says that it names folders when the change holds more files than a lesson does (ADR-1074)", async () => {
      const { at } = await reviewed();
      const made = async (count: number) => {
        await mkdir(resolve(at.root, "made"), { recursive: true });
        for (let index = 0; index < count; index += 1)
          await writeFile(resolve(at.root, `made/f-${index}.ts`), "export {};\n");
        await at.git("add", "made");
        await at.git("commit", "-q", "-m", `${count} files`);
        return at.git("rev-parse", "HEAD");
      };
      // With parser.ts and printer.ts the change holds 513 files.
      const problem = await at.run(
        ...([at.orin, "done", "--problem", "It is wrong.", "--commit", await made(511)] as const),
      );
      expect(problem.code, problem.text).toBe(0);
      expect(problem.text).toContain("names the folders of its 513 files");
    });

    it("is said when it was kept on no files, and the verdict stands", async () => {
      const { at } = await reviewed();
      const problem = await at.run(at.orin, "done", "--problem", "It does the wrong thing.");
      expect(problem.code, problem.text).toBe(0);
      expect(problem.text).toContain("but on no files: the work names no commit");
      expect(await memory(at.root, at.juno)).toHaveLength(1);
    });
  });

  // ADR-0895: a result sent back without a verdict left its worker the turn's words and no lesson.
  describe("the reason a result is returned with", () => {
    // pli_dddb9e67: it stands on the worker's move as a problem does, and is no reviewer's verdict.
    it("is listed on the worker's move as sent back, until the worker answers again", async () => {
      const at = await setup();
      const record = await given(at);
      const done = ["done", record.itemId, "--commit", at.commit] as const;
      expect((await at.run(at.orin, ...done)).code).toBe(0);
      const reason = "It drops the last line; keep it.";
      const back = await at.run(at.juno, "return", record.itemId, "--reason", reason);
      expect(back.code, back.text).toBe(0);
      expect((await at.run(at.orin, "list")).problems).toEqual([
        {
          itemId: record.itemId,
          reasons: [{ by: party(at.juno), text: reason, cause: "returned" }],
          lost: [],
        },
      ]);
      const session = io(at.root);
      expect(await runWorkCommand(["list"], session.value, caller(at.orin))).toBe(0);
      expect(session.stdout.join("")).toContain(
        `yours to do; ${at.juno} sent it back:\n  ${reason}`,
      );
      expect((await at.run(at.orin, ...done)).code).toBe(0);
      expect((await at.run(at.orin, "list")).problems).toEqual([]);
    });

    it("is needed before anything changes, unless the return names a commit", async () => {
      const at = await setup();
      const record = await given(at);
      const done = await at.run(at.orin, "done", record.itemId, "--commit", at.commit);
      expect(done.code, done.text).toBe(0);
      const revision = async () =>
        (await at.store((storage) => readWorkLedger(storage))).records.get(record.itemId)!.revision;
      const before = await revision();
      for (const bare of [[], ["--reason", "  "], ["--reason", "x".repeat(8_001)]])
        expect(await at.run(at.juno, "return", record.itemId, ...bare)).toMatchObject({
          code: 1,
          error: { code: "work_usage" },
        });
      expect(await revision()).toBe(before);
      expect(await memory(at.root, at.orin)).toEqual([]);
    });

    it("stays with the record for the call, and is the worker's lesson on the file it names", async () => {
      const at = await setup();
      const record = await given(at);
      const done = await at.run(at.orin, "done", record.itemId, "--commit", at.commit);
      expect(done.code, done.text).toBe(0);
      const file = ".lervo/.gitignore";
      const reason = `${file}:1 drops the last line; keep it.`;
      const back = await at.run(at.juno, "return", record.itemId, "--reason", reason);
      expect(back.code, back.text).toBe(0);
      const kept = await readWorkWords(record.itemId, workWordsDirectory(caller(at.juno)));
      expect(kept.filter((exchange) => exchange.reason)).toMatchObject([
        { revision: back.record!.revision, by: { agentId: at.juno }, text: reason, reason: true },
      ]);
      expect(await memory(at.root, at.orin)).toMatchObject([
        {
          kind: "feedback",
          text: `Sent back at ${at.commit.slice(0, 9)}: ${reason}`,
          scope: { paths: [file] },
        },
      ]);
      expect(await memory(at.root, at.juno)).toEqual([]);
    });

    it("is on a file the fix made, which the judged commit does not hold (ADR-1074)", async () => {
      const at = await setup();
      const record = await given(at);
      const done = await at.run(at.orin, "done", record.itemId, "--commit", at.commit);
      expect(done.code, done.text).toBe(0);
      await writeFile(resolve(at.root, "made-by-the-fix.ts"), "export {};\n");
      await at.git("add", "made-by-the-fix.ts");
      await at.git("commit", "-q", "-m", "fix");
      const reason = ".lervo/.gitignore was wrong; the guard stands in made-by-the-fix.ts.";
      const back = await at.run(at.juno, "return", record.itemId, "--reason", reason);
      expect(back.code, back.text).toBe(0);
      expect(await memory(at.root, at.orin)).toMatchObject([
        { scope: { paths: [".lervo/.gitignore", "made-by-the-fix.ts"] } },
      ]);
    });

    it("says that the sender's checkout gave no files, and keeps the reason on the change (ADR-1074)", async () => {
      const at = await setup();
      const record = await given(at);
      const done = await at.run(at.orin, "done", record.itemId, "--commit", at.commit);
      expect(done.code, done.text).toBe(0);
      // A branch without a commit holds no files to list.
      await at.git("checkout", "-q", "--orphan", "empty");
      const reason = ".lervo/.gitignore was wrong.";
      const back = await at.run(at.juno, "return", record.itemId, "--reason", reason);
      expect(back.code, back.text).toBe(0);
      expect(back.text).toContain("could not be listed");
      expect(await memory(at.root, at.orin)).toMatchObject([
        { scope: { paths: [".lervo/.gitignore"] } },
      ]);
    });

    it("is refused where a question is answered or taken back", async () => {
      const at = await setup();
      const record = await given(at);
      const asked = await at.run(at.orin, "ask", record.itemId, "--question", "A or B?");
      expect(asked.code, asked.text).toBe(0);
      for (const [who, said] of [
        [at.juno, "give your answer with --answer <text>"],
        [at.orin, "not a question"],
      ] as const) {
        const back = await at.run(who, "return", record.itemId, "--reason", "Use the queue.");
        expect(back).toMatchObject({ code: 1, error: { code: "work_usage" } });
        expect(back.text).toContain(said);
      }
    });
  });

  // pli_9d2c82ed: #1112 was approved at its head, took main twice, and landed by a merge commit.
  describe("a merge commit that lands an approved head with main merged on top", () => {
    /** Juno's own work, reviewed by Orin, who approves its head on branch `feature`. */
    async function approvedHead() {
      const at = await setup();
      await at.owner(at.juno);
      const ask = ["--title", "Write it", "--done-when", "It is written"];
      const own = await at.run(at.juno, "assign", "--to", at.juno, ...ask);
      expect(own.code, own.text).toBe(0);
      const reviews = await at.run(
        at.juno,
        ...["assign", "--to", at.orin, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", own.record!.itemId, "--parent", ROOT],
      );
      expect(reviews.code, reviews.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("a\nb\nc\n");
      await at.turn(at.orin, reviews.record!);
      expect((await at.run(at.orin, "done", "--approve", "--commit", approved)).code).toBe(0);
      await at.turn(at.juno, own.record!);
      /** A commit on main, then back on the feature branch. */
      const onMain = async (file: string, text: string) => {
        await at.git("checkout", "-q", "main");
        await writeFile(resolve(at.root, file), text);
        await at.git("add", ".");
        await at.git("commit", "-q", "-m", `main: ${file}`);
        await at.git("checkout", "-q", "feature");
      };
      const land = async () => {
        await at.git("checkout", "-q", "main");
        await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
        return at.git("rev-parse", "HEAD");
      };
      return { at, onMain, land };
    }

    it("closes the work when each merge of main is Git's own merge", async () => {
      const { at, onMain, land } = await approvedHead();
      await onMain("other.txt", "theirs");
      await at.git("merge", "-q", "--no-edit", "main");
      await onMain("more.txt", "more");
      await at.git("merge", "-q", "--no-edit", "main");
      await onMain("last.txt", "last");
      expect(await at.run(at.juno, "done", "--commit", await land())).toMatchObject({
        code: 0,
        record: { state: "done" },
      });
    });

    it("refuses, naming the merge and its code, when a conflict was resolved by hand", async () => {
      const { at, onMain, land } = await approvedHead();
      await onMain("work.txt", "a\nb\nZ\n");
      await at.git("merge", "-q", "--no-edit", "main").catch(() => "");
      await writeFile(resolve(at.root, "work.txt"), "a\nb\nc and Z\n");
      await at.git("commit", "-q", "-am", "resolved by hand");
      const resolved = await at.git("rev-parse", "HEAD");
      const refused = await at.run(at.juno, "done", "--commit", await land());
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: resolved, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).toContain(`merge ${resolved}`);
      expect(refused.error!.message).toContain("(merge_resolved_by_hand)");
    });

    // pli_1366198f: #1124's own result, the merge `0b65e6a4b` of the approved `85c733953`, was
    // refused when its requester took it, because only a named --commit reached Git.
    it("lets the requester take a result whose merge commit lands the approved head", async () => {
      const at = await setup();
      const work = await given(at);
      const review = await at.run(
        at.juno,
        ...["assign", "--to", at.juno, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", work.itemId, "--parent", ROOT],
      );
      expect(review.code, review.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("reviewed");
      const verdict = ["done", review.record!.itemId, "--approve", "--commit", approved];
      expect((await at.run(at.juno, ...verdict)).code).toBe(0);
      await at.git("checkout", "-q", "main");
      await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
      const merge = await at.git("rev-parse", "HEAD");
      const result = await at.run(at.orin, "done", work.itemId, "--commit", merge);
      expect(result.code, result.text).toBe(0);
      const taken = await at.run(at.juno, "done", work.itemId);
      expect(taken, taken.text).toMatchObject({
        code: 0,
        record: { itemId: work.itemId, state: "done", result: { commit: merge } },
      });
    });

    /** A merge of `branch` into the checkout that adds a file Git's own merge would not. */
    async function mergeWithExtra(at: Setup, branch: string, extra: string): Promise<string> {
      await at.git("merge", "-q", "--no-ff", "--no-commit", branch);
      await writeFile(resolve(at.root, extra), "slipped in");
      await at.git("add", ".");
      await at.git("commit", "-q", "--no-edit");
      return at.git("rev-parse", "HEAD");
    }

    /**
     * Orin's work for Juno, whose head Juno's review approved, then took main by a merge with an
     * added change, and landed by a clean merge commit that Orin gives as its result.
     */
    async function heldWithChangedUpdate() {
      const at = await setup();
      const work = await given(at);
      const review = await at.run(
        at.juno,
        ...["assign", "--to", at.juno, "--title", "Review it", "--done-when", "A verdict"],
        ...["--reviews", work.itemId, "--parent", ROOT],
      );
      expect(review.code, review.text).toBe(0);
      await at.git("checkout", "-q", "-b", "feature");
      const approved = await at.committed("reviewed");
      const verdict = ["done", review.record!.itemId, "--approve", "--commit", approved];
      expect((await at.run(at.juno, ...verdict)).code).toBe(0);
      await at.git("checkout", "-q", "main");
      await writeFile(resolve(at.root, "other.txt"), "theirs");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "main moves");
      await at.git("checkout", "-q", "feature");
      const update = await mergeWithExtra(at, "main", "unreviewed.txt");
      await at.git("checkout", "-q", "main");
      await at.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
      const landed = await at.git("rev-parse", "HEAD");
      const result = await at.run(at.orin, "done", work.itemId, "--commit", landed);
      expect(result.code, result.text).toBe(0);
      return { at, work, update };
    }

    // pli_9b0f6c60 (Bora on 44c7f7e1f): the take #1165 fixed says why it is refused (rule_71ba2fb3).
    it("names the held result's merge when its requester's take is refused", async () => {
      const { at, work, update } = await heldWithChangedUpdate();
      const refused = await at.run(at.juno, "done", work.itemId);
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: update, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).toContain("(merge_resolved_by_hand)");
    });

    // Bora on d0ecbe70b: a result given while Git read the old one starts the take over, so its
    // refusal names the merge of the result the rules judged.
    it("reads again a result given while Git read the one before", async () => {
      const { at, work } = await heldWithChangedUpdate();
      await at.git("checkout", "-q", "-b", "second");
      await writeFile(resolve(at.root, "second.txt"), "second");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "second");
      await at.git("checkout", "-q", "main");
      const again = await mergeWithExtra(at, "second", "second-extra.txt");
      beforeLanded.run = async () => {
        const back = await at.run(at.juno, "return", work.itemId, "--reason", "Not yet");
        expect(back.code, back.text).toBe(0);
        const given = await at.run(at.orin, "done", work.itemId, "--commit", again);
        expect(given.code, given.text).toBe(0);
      };
      const refused = await at.run(at.juno, "done", work.itemId);
      expect(beforeLanded.run).toBeNull();
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_not_approved",
          merges: [{ merge: again, code: "merge_resolved_by_hand" }],
        },
      });
    });

    // pli_9b0f6c60 (Bora on 48cd7b006): a refusal names only the misses of the commits it judged.
    it("names in each refusal only the merges of the commits it judged", async () => {
      const { at, work, update } = await heldWithChangedUpdate();
      // Juno ends its own record with a merge of its own that Git would not count either.
      await at.git("checkout", "-q", "-b", "side");
      await writeFile(resolve(at.root, "side.txt"), "side");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "side");
      await at.git("checkout", "-q", "main");
      const own = await mergeWithExtra(at, "side", "own-extra.txt");
      const refused = await at.run(at.juno, "done", ROOT, "--commit", own);
      expect(refused).toMatchObject({
        code: 1,
        error: {
          code: "work_result_unapproved",
          involves: [work.itemId],
          merges: [{ merge: update, code: "merge_resolved_by_hand" }],
        },
      });
      expect(refused.error!.message).not.toContain(own);
    });
  });

  it("keeps a plan close in an agent's session as that agent's decision, and none outside one", async () => {
    const at = await setup();
    const add = (title: string) =>
      at.store(
        (storage) =>
          capturePlanItem(storage, {
            title,
            parentId: null,
            kind: "plan",
            source: {
              origin: "agent_command",
              provider: null,
              sessionDigest: null,
              transcriptOffset: null,
            },
          }).itemId,
      );
    const kept = await add("Batch the capture queue");
    const outside = await add("Show the backlog");
    const plan = async (environment: NodeJS.ProcessEnv, ...args: string[]) => {
      const session = io(at.root);
      expect(await runPlanCommand(args, session.value, environment), session.stderr.join("")).toBe(
        0,
      );
    };
    await plan(caller(at.juno), "cancel", kept, "--reason", "ADR-0701 removes the queue");
    await plan({}, "cancel", outside, "--reason", "Not needed");
    // Another's work record closed through `lervo plan` is not the closer's work.
    const work = await given(at);
    await plan(caller(at.juno), "cancel", work.itemId, "--reason", "Taken over");
    const memory = await openKnowledgeStoreStorage(at.root);
    try {
      expect((await readAgentMemory(memory, null)).entries.map(({ entry }) => entry)).toEqual([
        expect.objectContaining({
          agentId: at.juno,
          kind: "decision",
          subject: `plan/${kept.slice(4)}`,
          text: 'Cancelled "Batch the capture queue": ADR-0701 removes the queue',
        }),
      ]);
    } finally {
      await memory.close();
    }
  });

  it("asks whoever asked for the work, and takes the answer", async () => {
    const at = await setup();
    const record = await given(at);
    const asked = await at.run(at.orin, "ask", "--question", "A or B?");
    expect(asked, asked.text).toMatchObject({
      code: 0,
      record: { with: party(at.juno), question: true },
    });
    const again = await at.run(at.orin, "ask", "--question", "A or B?");
    expect(again).toMatchObject({ code: 1, error: { code: "work_not_yours" } });
    const answered = await at.run(at.juno, "return", record.itemId, "--answer", "Use the queue.");
    expect(answered).toMatchObject({ code: 0, record: { with: party(at.orin), question: false } });
    // Nothing new since: the second question goes one step up, to the owner.
    const second = await at.run(at.orin, "ask", "--question", "A or B?");
    expect(second).toMatchObject({ code: 0, record: { with: { kind: "owner" } } });
  });

  it("asks only whom --to names, and refuses one not above (Orin's #1389 J3)", async () => {
    const at = await setup();
    const record = await given(at);
    // Unnamed, the question would go to Juno; named, it goes nowhere else.
    const self = await at.run(at.orin, "ask", "--to", at.orin, "--question", "A or B?");
    expect(self).toMatchObject({ code: 1, error: { code: "work_not_above" } });
    const unknown = await at.run(
      at.orin,
      "ask",
      "--to",
      `agt_${"0".repeat(24)}`,
      "--question",
      "A or B?",
    );
    expect(unknown).toMatchObject({ code: 1, error: { code: "work_not_above" } });
    expect(
      (await at.store((storage) => readWorkLedger(storage).records)).get(record.itemId),
    ).toMatchObject({ with: party(at.orin), question: false });
  });

  it("asks the same agent again after a commit in the agent's own worktree, wherever it runs", async () => {
    await inWorktree(async (at, { commit, others }) => {
      const record = await given(at);
      await at.run(at.orin, "ask", "--question", "A or B?");
      await at.run(at.juno, "return", record.itemId, "--answer", "Yes.");
      // A commit made elsewhere is not the agent's own.
      await others("elsewhere");
      // The reflog keeps whole seconds.
      await new Promise((done) => setTimeout(done, 1100));
      await commit("own");
      expect(await at.run(at.orin, "ask", "--question", "A or B?")).toMatchObject({
        record: { with: party(at.juno) },
      });
      await at.run(at.juno, "return", record.itemId, "--answer", "Still yes.");
      expect(await at.run(at.orin, "ask", "--question", "A or B?")).toMatchObject({
        record: { with: { kind: "owner" } },
      });
    });
  });

  it("records the session a change really ran under, whatever the environment says", async () => {
    const at = await setup();
    await given(at);
    // A process of Juno's session runs the command as if it were Orin's.
    const child = spawn(process.execPath, [
      "-e",
      "setTimeout(() => {}, 60000)",
      sessionOf(at.juno),
    ]);
    try {
      const asOrin = await callerOfWork(
        { ...process.env, ...caller(at.orin) },
        { evidenceRoot: at.root },
        child.pid,
      );
      expect(asOrin.agent).toEqual(party(at.orin));
      expect(await asOrin.executedBy()).toBe(digest(at.juno));
      const now = new Date().toISOString();
      const executedBy = await asOrin.executedBy();
      await at.store((storage) =>
        moveWork(storage, (ledger) => ownerStopped(ledger, party(at.juno)), { now, executedBy }),
      );
      const changed = await at.store((storage) =>
        storage.events.list({ types: ["plan.work.changed"], afterSeq: 0, limit: 50 }).at(-1),
      );
      expect(changed?.sessionId).toBe(`ses_terminal_${digest(at.juno).slice(7, 31)}`);
    } finally {
      child.kill();
    }
  });

  it("sends a result back without end only while each result is really new", async () => {
    await inWorktree(async (at, { commit }) => {
      const record = await given(at);
      const give = giver(at, record);
      expect(await give(await commit("first"))).toEqual(party(at.orin));
      expect(await give(await commit("second"))).toEqual(party(at.orin));
      const third = await commit("third");
      expect(await give(third)).toEqual(party(at.orin));
      // The same one again is not new, so it goes one step up.
      expect(await give(third)).toEqual({ kind: "owner" });
    });
  });

  it.each([
    ["names the fix's commit, and stays with the worker", true],
    ["names no commit, and stays with the worker too (ADR-0905)", false],
  ])("sends a result back a second time that %s", async (_what, named) => {
    await inWorktree(async (at, { commit }) => {
      const record = await given(at);
      const give = giver(at, record);
      expect(await give(await commit("first"))).toEqual(party(at.orin));
      // The fix is committed, but the result that follows names no commit.
      const fix = await commit("fix");
      const done = await at.run(at.orin, "done", record.itemId);
      expect(done.code, done.text).toBe(0);
      const args = named
        ? ["--commit", fix, "--branch", "lervo/session-fixture"]
        : ["--reason", "No"];
      const second = await at.run(at.juno, "return", record.itemId, ...args);
      expect(second, second.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
    });
  });

  it("sends a new finding without a commit back to its worker, and says why the last goes up", async () => {
    await inWorktree(async (at) => {
      const record = await given(at);
      const back = async () => {
        const done = await at.run(at.orin, "done", record.itemId);
        expect(done.code, done.text).toBe(0);
        return at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
      };
      for (let round = 0; round < 3; round += 1)
        expect(await back()).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      const up = await back();
      expect(up, up.text).toMatchObject({ code: 0, record: { with: { kind: "owner" } } });
    });
  });

  it("keeps two rounds of a review's problem and fix between reviewer and reviewee (pli_32684804)", async () => {
    await inWorktree(async (at, { commit }) => {
      const hired = io(at.root);
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
      const reviewer = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
      // The reviewer works in a worktree of its own, where the reviewee's fixes are not (#1029).
      await launchSession(reviewer, "claude", "lervo/reviewer-fixture");
      await at.owner(at.juno);
      const own = await at.run(
        at.juno,
        "assign",
        "--to",
        at.juno,
        "--title",
        "Write it",
        "--done-when",
        "It is written",
      );
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        reviewer,
        "--title",
        "Review it",
        "--done-when",
        "A verdict",
        "--reviews",
        own.record!.itemId,
        "--parent",
        ROOT,
      );
      expect(review.code, review.text).toBe(0);
      const reviewId = review.record!.itemId;
      const fixes: string[] = [];
      for (const round of ["first fix", "second fix"]) {
        const problem = await at.run(reviewer, "done", reviewId, "--problem", `${round} needed`);
        expect(problem.code, problem.text).toBe(0);
        fixes.push(await commit(round));
        const back = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
      }
      // The same fix named again is nothing new: it is refused, and a send-back without it takes
      // the reviewer's new verdict, which has no commit, back to the reviewer (ADR-0905).
      expect((await at.run(reviewer, "done", reviewId, "--problem", "Still wrong")).code).toBe(0);
      const again = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
      const back = await at.run(at.juno, "return", reviewId, "--reason", "It is fixed");
      expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
    });
  });

  it("keeps the fix a review made without --reviews is sent back with (pli_db455d08)", async () => {
    // Noel sent Orin's review of #1260 back twice with his fix; the reviewer was taken for its
    // author, its worktree held no such commit, and the fix was dropped without a word.
    await inWorktree(async (at, { commit }) => {
      const hired = io(at.root);
      await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
      const reviewer = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
      await launchSession(reviewer, "claude", "lervo/reviewer-fixture");
      await at.owner(at.juno);
      const review = await at.run(
        at.juno,
        "assign",
        "--to",
        reviewer,
        "--title",
        "Review #1260",
        "--done-when",
        "A verdict",
        "--parent",
        ROOT,
      );
      expect(review.code, review.text).toBe(0);
      const reviewId = review.record!.itemId;
      const fixes: string[] = [];
      for (const round of ["first fix", "second fix"]) {
        const problem = await at.run(reviewer, "done", reviewId, "--problem", `${round} needed`);
        expect(problem.code, problem.text).toBe(0);
        fixes.push(await commit(round));
        const back = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(reviewer) } });
        const records = await at.store((storage) => readWorkLedger(storage).records);
        expect(records.get(reviewId)?.sentBack?.commit).toBe(fixes.at(-1));
      }
      // The same fix named again is refused with the reason, and the record stays where it was.
      expect((await at.run(reviewer, "done", reviewId, "--problem", "Still wrong")).code).toBe(0);
      const again = await at.run(at.juno, "return", reviewId, "--commit", fixes.at(-1)!);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
      expect(again.text).toContain("not a new fix");
      const records = await at.store((storage) => readWorkLedger(storage).records);
      expect(records.get(reviewId)?.sentBack?.commit).toBe(fixes.at(-1));
    });
  });

  it("checks the commit a return names, and counts only a new one", async () => {
    await inWorktree(async (at, { commit, git }) => {
      const record = await given(at);
      const give = giver(at, record);
      const first = await commit("first");
      expect(await give(first)).toEqual(party(at.orin));
      await commit("fix");
      await at.run(at.orin, "done", record.itemId);
      const unknown = await at.run(at.juno, "return", record.itemId, "--commit", "f".repeat(40));
      expect(unknown).toMatchObject({ code: 1, error: { code: "work_commit_unknown" } });
      const elsewhere = await at.run(
        at.juno,
        "return",
        record.itemId,
        "--commit",
        await git("rev-parse", "HEAD"),
        "--branch",
        "main",
      );
      expect(elsewhere).toMatchObject({ code: 1, error: { code: "work_branch_without_commit" } });
      // The earlier result's commit is nothing new, so naming it is refused with the reason.
      const old = await at.run(at.juno, "return", record.itemId, "--commit", first);
      expect(old, old.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
    });
  });

  it.each(NOTHING_NEW)("does not take %s for something new", async (_what, made) => {
    await inWorktree(async (at, own) => {
      await own.others("before");
      const record = await given(at);
      const give = giver(at, record);
      for (const text of ["first", "second"])
        expect(await give(await own.commit(text))).toEqual(party(at.orin));
      expect(await give(await made(own))).toEqual({ kind: "owner" });
    });
  });

  it.each(NOTHING_NEW)(
    "does not take %s for something new when the return names it",
    async (_what, made) => {
      await inWorktree(async (at, own) => {
        await own.others("before");
        const record = await given(at);
        const give = giver(at, record);
        expect(await give(await own.commit("first"))).toEqual(party(at.orin));
        // From here the results name no commit; the one sending them back names it.
        const done = async () => {
          const result = await at.run(at.orin, "done", record.itemId);
          expect(result.code, result.text).toBe(0);
        };
        await done();
        const second = await own.commit("second");
        const back = await at.run(at.juno, "return", record.itemId, "--commit", second);
        expect(back, back.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
        await done();
        // A named commit that is nothing new is refused, never dropped (pli_5e9065ab).
        const refused = await at.run(at.juno, "return", record.itemId, "--commit", await made(own));
        expect(refused, refused.text).toMatchObject({
          code: 1,
          error: { code: "work_commit_not_new" },
        });
        // Sent back without it, the worker's new result, which names no commit, goes to it again.
        const again = await at.run(at.juno, "return", record.itemId, "--reason", "Not yet");
        expect(again, again.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      });
    },
  );

  it("takes a merge whose conflict the worker resolved as the fix a return names (pli_4b5dfd7e)", async () => {
    await inWorktree(async (at, own) => {
      const record = await given(at);
      expect(await giver(at, record)(await own.commit("first"))).toEqual(party(at.orin));
      const done = await at.run(at.orin, "done", record.itemId);
      expect(done.code, done.text).toBe(0);
      // Main changes the same file, so merging it stops at a conflict the worker resolves.
      await writeFile(resolve(at.root, "own.txt"), "theirs");
      await at.git("add", ".");
      await at.git("commit", "-q", "-m", "theirs");
      await own.git("merge", "-q", "--no-commit", "main").catch(() => undefined);
      const merge = await own.commit("both");
      expect(await own.git("log", "-g", "-n1", "--format=%gs")).toMatch(/^commit \(merge\):/u);
      const back = await at.run(at.juno, "return", record.itemId, "--commit", merge);
      expect(back, back.text).toMatchObject({ code: 0, record: { with: party(at.orin) } });
      await at.run(at.orin, "done", record.itemId);
      const again = await at.run(at.juno, "return", record.itemId, "--commit", merge);
      expect(again, again.text).toMatchObject({ code: 1, error: { code: "work_commit_not_new" } });
    });
  });

  it("ends work on a commit that was there before, which is ground but nothing new", async () => {
    await inWorktree(async (at, { others }) => {
      const before = await others("already finished here");
      const record = await given(at);
      const done = await at.run(at.orin, "done", "--commit", before);
      expect(done, done.text).toMatchObject({ code: 0, record: { result: { commit: before } } });
      const end = await at.run(at.juno, "done", "--commit", before);
      expect(end, end.text).toMatchObject({ code: 0, record: { state: "done" } });
      const records = await at.store((storage) => readWorkLedger(storage).records);
      expect(records.get(record.itemId)).toMatchObject({ state: "done" });
    });
  });

  it("names next steps as records that bring the agent back, with a move or alone (pli_a0cabb24)", async () => {
    const at = await setup();
    const record = await given(at);
    // Orin's own step after its work, recorded with the move that records it.
    const own = await at.run(
      at.orin,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Check the parser on the install",
      "--done-when",
      "Checked",
      "--after",
      record.itemId,
    );
    expect(own.code, own.text).toBe(0);
    const next = await at.run(at.orin, "next", own.record!.itemId, record.itemId);
    expect(next, next.text).toMatchObject({ code: 0, next: [own.record!.itemId, record.itemId] });
    // Work that does not bring Orin back is refused, and nothing is written.
    const before = await at.store((storage) =>
      readWorkLedger(storage).nextNamed.get(digest(at.orin)),
    );
    const juno = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      "--title",
      "Juno's",
      "--done-when",
      "Done",
    );
    expect(await at.run(at.orin, "next", juno.record!.itemId)).toMatchObject({
      code: 1,
      error: { code: "work_next_not_yours" },
    });
    expect(
      await at.store((storage) => readWorkLedger(storage).nextNamed.get(digest(at.orin))),
    ).toEqual(before);
    expect(await at.run(at.orin, "next", "none")).toMatchObject({ code: 0, next: [] });
    // Work Orin asked Juno about is Juno's move now, and the answer brings it back to Orin.
    expect((await at.run(at.orin, "ask", record.itemId, "--question", "A or B?")).code).toBe(0);
    expect(await at.run(at.orin, "next", record.itemId)).toMatchObject({
      code: 0,
      next: [record.itemId],
    });
    expect((await at.run(at.orin, "next", "none", record.itemId)).code).toBe(1);
    // A move names them in the same write; a refused step refuses the move.
    expect(
      await at.run(at.orin, "drop", own.record!.itemId, "--next", juno.record!.itemId),
    ).toMatchObject({ code: 1, error: { code: "work_next_not_yours" } });
    expect(await at.run(at.orin, "drop", own.record!.itemId, "--next", "none")).toMatchObject({
      code: 0,
      record: { state: "cancelled" },
    });
    // An assign names the work it creates with `--next new`, in the same write (Orin, #1252).
    const created = await at.run(
      at.orin,
      "assign",
      "--to",
      at.orin,
      "--title",
      "Report the parser's install",
      "--done-when",
      "Reported",
      "--next",
      "new",
    );
    expect(created.code, created.text).toBe(0);
    expect(
      await at.store((storage) => readWorkLedger(storage).nextNamed.get(digest(at.orin))?.next),
    ).toEqual([created.record!.itemId]);
    expect((await at.run(at.orin, "next", "new")).text).toContain(
      "--next new names the work an assign with --title creates",
    );
    // Too many steps say so, never that a step is not the agent's.
    const many = Array.from(
      { length: 17 },
      (_, index) => `pli_${index.toString(16).padStart(24, "0")}`,
    );
    expect((await at.run(at.orin, "next", ...many)).text).toContain(
      "Name at most 16 next steps at once",
    );
  });

  it("refuses the whole command when its lesson cannot be kept, and keeps both on the retry (pli_dcb45a59)", async () => {
    const at = await setup();
    const record = await given(at);
    const lesson =
      "A notice code the installed app does not know shows as a warning, so gate it behind a capability.";
    // No commit and no path: the lesson names no subject, so nothing changes and it says what to add.
    const refused = await at.run(at.orin, "done", "--learned", lesson);
    expect(refused).toMatchObject({ code: 1, error: { code: "work_learned_not_kept" } });
    expect(refused.text).toContain("Nothing was changed");
    expect(refused.text).toContain("--learned-new-subject");
    const after = await at.store((storage) => readWorkLedger(storage).records.get(record.itemId));
    expect(after).toMatchObject({ revision: record.revision, result: null, with: party(at.orin) });
    expect(await memory(at.root, at.orin)).toEqual([]);
    // A path nothing is at is refused before the change too, with a code of its own (pli_86f36fb3).
    const gone = await at.run(
      at.orin,
      "done",
      "--learned",
      lesson,
      "--learned-path",
      "src/gone.ts",
    );
    expect(gone).toMatchObject({ code: 1, error: { code: "work_learned_path_missing" } });
    expect(gone.text).toContain("Nothing was changed");
    expect(
      await at.store((storage) => readWorkLedger(storage).records.get(record.itemId)),
    ).toMatchObject({ revision: record.revision, result: null });
    // The same command with a subject records the result and keeps the lesson.
    const kept = await at.run(
      at.orin,
      "done",
      "--learned",
      lesson,
      "--learned-new-subject",
      "core-link/notices",
    );
    expect(kept, kept.text).toMatchObject({ code: 0, record: { itemId: record.itemId } });
    expect(await memory(at.root, at.orin)).toMatchObject([
      { subject: "core-link/notices", text: lesson },
    ]);
  });

  it("shows a lesson the session had not seen when it refuses, so the same command run again replaces it (Bora, #1276)", async () => {
    const at = await setup();
    const record = await given(at);
    // Another session of Orin's left a lesson on the subject, now at rest: this session never saw it.
    const storage = await openKnowledgeStoreStorage(at.root, { home: sessionStateDirectory() });
    try {
      await recordAgentMemory(storage, {
        entry: {
          schemaVersion: 1,
          agentId: at.orin,
          workspaceId: CONVERSATION,
          subject: "core-link/notices",
          kind: "decision",
          text: "An older lesson on notices that a later finding put to rest.",
          scope: { paths: [], actions: [] },
          source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
          anchors: [],
          closesOn: [],
          level: "agent",
          recordedAt: "2026-12-06T07:00:00.000Z",
          dormant: { reason: "retired", at: "2026-12-06T07:10:00.000Z" },
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
    } finally {
      await storage.close();
    }
    const lesson =
      "Gate a new notice code behind a capability, since the installed app shows unknown codes as warnings.";
    const args = ["done", "--learned", lesson, "--learned-subject", "core-link/notices"];
    const refused = await at.run(at.orin, ...args);
    expect(refused).toMatchObject({ code: 1, error: { code: "work_learned_not_kept" } });
    expect(refused.text).toContain("An older lesson on notices that a later finding put to rest.");
    expect(refused.text).toContain("Run the same command again to replace it");
    expect(
      await at.store((storage) => readWorkLedger(storage).records.get(record.itemId)?.result),
    ).toBeNull();
    // The refusal showed it, so the same command now records the result and replaces the lesson.
    const kept = await at.run(at.orin, ...args);
    expect(kept, kept.text).toMatchObject({ code: 0, record: { itemId: record.itemId } });
    expect(await memory(at.root, at.orin)).toMatchObject([
      { subject: "core-link/notices", text: lesson },
    ]);
  });

  // #1243's real run (2026-12-06): eight lessons at `work done` replaced a version that kept another
  // session's text beside its own, and each such text was lost.
  it("keeps the texts kept beside a lesson it replaces, and names its session as the store does (#1243)", async () => {
    const at = await setup();
    const record = await given(at);
    const other = "Another session's lesson on notices, kept beside and not yet merged.";
    const storage = await openKnowledgeStoreStorage(at.root, { home: sessionStateDirectory() });
    try {
      const shown = await recordAgentMemory(storage, {
        entry: {
          schemaVersion: 1,
          agentId: at.orin,
          workspaceId: CONVERSATION,
          subject: "core-link/notices",
          kind: "decision",
          text: "The lesson on notices this session replaces.",
          scope: { paths: [], actions: [] },
          // This session wrote the version's own text; a text of unknown session stays beside.
          source: {
            origin: "agent_record",
            sessionDigest: sha256(sessionOf(at.orin)),
            workDigest: null,
            evidence: [],
          },
          anchors: [],
          closesOn: [],
          level: "agent",
          recordedAt: "2026-12-06T07:00:00.000Z",
          unmerged: [
            {
              text: other,
              kind: "decision",
              sessionDigest: `sha256:${"2".repeat(64)}`,
              recordedAt: "2026-12-06T06:59:00.000Z",
            },
          ],
        },
        checkEvidence: async () => ({ verdict: "verified" }),
      });
      // This session was shown the version with both texts, so it is the lesson's base.
      await markMemoryShown(
        at.root,
        { provider: "claude", providerSessionId: sessionOf(at.orin) },
        shown.itemId,
        shown.contentHash,
      );
    } finally {
      await storage.close();
    }
    const lesson =
      "Gate a new notice code behind a capability, since the installed app shows unknown codes as warnings.";
    const kept = await at.run(
      at.orin,
      "done",
      "--learned",
      lesson,
      "--learned-subject",
      "core-link/notices",
    );
    expect(kept, kept.text).toMatchObject({ code: 0, record: { itemId: record.itemId } });
    expect(kept.text).toContain(other);
    const [entry] = await memory(at.root, at.orin);
    // The replaced text goes to history; the text kept beside it stays, still unmerged.
    expect(entry).toMatchObject({ text: lesson });
    expect(entry!.unmerged?.map(({ text }) => text)).toEqual([other]);
    expect(entry!.source.sessionDigest).toBe(sha256(sessionOf(at.orin)));
  });

  it("says to keep a lesson by itself, not to run the command again, when it became unkeepable after the change (Bora, #1276)", async () => {
    const at = await setup();
    const record = await given(at);
    const lesson =
      "Gate a new notice code behind a capability, since the installed app shows unknown codes as warnings.";
    // Between the check and the write, another session leaves a lesson on the subject, at rest.
    vi.mocked(checkLearnedFirst).mockImplementationOnce(async (...args) => {
      const actual = await vi.importActual<typeof import("../src/work-learned-command.js")>(
        "../src/work-learned-command.js",
      );
      await actual.checkLearnedFirst(...args);
      const storage = await openKnowledgeStoreStorage(at.root, { home: sessionStateDirectory() });
      try {
        await recordAgentMemory(storage, {
          entry: {
            schemaVersion: 1,
            agentId: at.orin,
            workspaceId: CONVERSATION,
            subject: "core-link/notices",
            kind: "decision",
            text: "Another session's lesson, written meanwhile and put to rest.",
            scope: { paths: [], actions: [] },
            source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
            anchors: [],
            closesOn: [],
            level: "agent",
            recordedAt: "2026-12-06T07:00:00.000Z",
            dormant: { reason: "retired", at: "2026-12-06T07:10:00.000Z" },
          },
          checkEvidence: async () => ({ verdict: "verified" }),
        });
      } finally {
        await storage.close();
      }
    });
    const done = await at.run(
      at.orin,
      "done",
      "--learned",
      lesson,
      "--learned-new-subject",
      "core-link/notices",
    );
    expect(done, done.text).toMatchObject({ code: 0, record: { itemId: record.itemId } });
    const said = (done as { warnings?: string[] }).warnings?.join("\n") ?? "";
    expect(said).toMatch(/^The work changed, but what you learned was not kept: your lesson/u);
    expect(said).toContain("Keep it with `lervo agent memory record`");
    expect(said).not.toContain("Run the same command again");
  });

  it("hands work over, drops it, and puts it aside", async () => {
    const at = await setup();
    const record = await given(at);
    const hired = io(at.root);
    await runAgentCommand(["hire", "--role", "developer", "--write", "--json"], hired.value);
    const haru = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    const handed = await at.run(at.juno, "assign", record.itemId, "--to", haru);
    expect(handed, handed.text).toMatchObject({ code: 0, record: { worker: party(haru) } });
    // Whoever asked for the work stays above it.
    expect(await at.run(at.juno, "assign", record.itemId, "--to", at.juno)).toMatchObject({
      error: { code: "work_upward" },
    });
    const titled = await at.run(
      at.juno,
      "assign",
      record.itemId,
      "--to",
      at.orin,
      "--title",
      "other",
    );
    expect(titled.code).toBe(1);
    const notTheirs = await at.run(at.orin, "drop", record.itemId);
    // Who has it now, so the earlier worker stops (pli_5e788ca3).
    expect(notTheirs).toMatchObject({
      code: 1,
      error: {
        code: "work_not_yours",
        message: `It is not your move on this work. It is with ${haru} now.`,
      },
    });
    const taken = handed.record!;
    const result = { commit: "c".repeat(40), branch: null, verdict: null, messageDigest: null };
    expect(standsText({ ...taken, with: party(at.juno), result })).toBe(
      `It is with ${at.juno} now. ${haru} gave its result at ${result.commit}.`,
    );
    expect(standsText({ ...taken, with: { kind: "owner" } })).toBe(
      `It is with the owner now. ${haru} works on it.`,
    );
    expect(await at.run(at.juno, "drop", record.itemId, "--aside")).toMatchObject({
      code: 0,
      record: { state: "aside" },
    });
  });

  it("closes nothing for a done that names neither its work nor what came of it (pli_2de677af)", async () => {
    const at = await setup();
    const record = await given(at);
    const read = () => at.store((storage) => readWorkLedger(storage).records.get(record.itemId)!);
    const before = await read();
    for (const bare of [[], ["--next", "none"], ["--branch", "main"]])
      expect(await at.run(at.orin, "done", ...bare)).toMatchObject({
        code: 1,
        error: { code: "work_usage", message: expect.stringContaining("nothing was closed") },
      });
    expect(await read()).toEqual(before);
    // Naming what came of it is enough: the turn's own work ends without its ID.
    expect(await at.run(at.orin, "done", "--learned", "none")).toMatchObject({
      code: 0,
      record: { itemId: record.itemId },
    });
  });

  it("starts nothing for a stopped agent, and says what to do when the stopped one is gone", async () => {
    const at = await setup();
    const record = await given(at);
    const now = new Date().toISOString();
    await at.store((storage) =>
      moveWork(storage, (ledger) => ownerStopped(ledger, party(at.orin)), { now }),
    );
    expect(await at.run(at.orin, "done", "--learned", "none")).toMatchObject({
      code: 1,
      error: { code: "work_you_are_stopped" },
    });
    expect(await at.run(at.juno, "assign", record.itemId, "--to", at.juno)).toMatchObject({
      code: 1,
      error: { code: "work_stopped" },
    });
    await at.store((storage) =>
      moveWork(
        storage,
        (ledger) => retireParty(ledger, { party: party(at.orin), lead: party(at.juno) }),
        { now },
      ),
    );
    const gone = await at.run(at.juno, "assign", record.itemId, "--to", at.juno);
    expect(gone).toMatchObject({ code: 1, error: { code: "work_stopped_gone" } });
    expect(gone.error?.message).toContain("Drop it and assign it anew");
  });

  it("lists only the caller's own work", async () => {
    const at = await setup();
    const record = await given(at);
    const list = async (agentId: string) => {
      const session = io(at.root);
      expect(await runWorkCommand(["list"], session.value, caller(agentId))).toBe(0);
      return session.stdout.join("");
    };
    expect(await list(at.orin)).toBe(
      `Your move:\n- ${record.itemId} "Write the parser": yours to do\n`,
    );
    expect(await list(at.juno)).toBe(
      [
        "Waiting:",
        `- pli_${"1".repeat(24)} "The owner's message": waits for work under it`,
        "Given to others:",
        `- ${record.itemId} "Write the parser": with ${at.orin}`,
        "",
      ].join("\n"),
    );
    await at.run(at.orin, "done", "--learned", "none");
    expect(await list(at.juno)).toContain(
      `- ${record.itemId} "Write the parser": a result to take or send back`,
    );
    expect(await list(at.orin)).toBe(
      `Waiting:\n- ${record.itemId} "Write the parser": with ${at.juno}\n`,
    );
  });

  it("lists a turn that waits for its background work, which needs no command (pli_cd30d7e1)", async () => {
    const at = await setup();
    await given(at);
    const refused = io(at.root);
    expect(await runWorkCommand(["wait", "--pr", "12"], refused.value, caller(at.orin))).toBe(1);
    expect(refused.stderr.join("")).toContain("Unknown option '--pr'");
    const bare = io(at.root);
    expect(await runWorkCommand(["wait"], bare.value, caller(at.orin))).toBe(1);
    expect(bare.stderr.join("")).toContain(
      "Give one of --run -- <program>, --until <time>, and --landed <commit>.",
    );
    // A turn that waits for what it left running is listed so, and is not the agent's move.
    const room = await at.store((storage) => readWorkLedger(storage));
    const record = [...room.records.values()].find(({ worker }) => worker.agentId === at.orin)!;
    const orin = record.worker;
    const ledger = foldWorkLedger(
      waitForBackground(room, { itemId: record.itemId, agent: orin, now: record.createdAt }),
      room,
    );
    const own = ownWork(ledger, orin);
    expect(own.move).toEqual([]);
    expect(ownWorkText(own, orin)).toBe(
      `Waiting:\n- ${record.itemId} "Write the parser": waits for what your last turn left running\n`,
    );
  });

  it("is only for a session Lervo started for the agent, and only once the records are on", async () => {
    const at = await setup();
    const session = io(at.root);
    expect(
      await runWorkCommand(["list", "--json"], session.value, {
        ...caller(at.orin),
        LERVO_AGENT_ID: at.juno,
      }),
    ).toBe(1);
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({
      error: { code: "agent_not_caller" },
    });
    const plain = io(at.root);
    expect(
      await runWorkCommand(["list", "--json"], plain.value, {
        LERVO_USER_STATE_DIRECTORY: caller(at.orin).LERVO_USER_STATE_DIRECTORY,
      }),
    ).toBe(1);
    const older = await repository(21);
    const inactive = io(older.root);
    const args = ["assign", "--to", older.orin, "--title", "t", "--done-when", "d", "--json"];
    expect(await runWorkCommand(withLearned(args), inactive.value, caller(older.juno))).toBe(1);
    expect(JSON.parse(inactive.stdout.join(""))).toMatchObject({
      error: { code: "work_inactive" },
    });
  });

  it.each([
    [["close"], "Specify a work action"],
    [["list", `pli_${"1".repeat(24)}`, `pli_${"2".repeat(24)}`], "takes one <item-id>"],
    [["return"], "Name the work"],
    [["return", "pli_1"], "is not the ID of work"],
    [["drop", `pli_${"1".repeat(24)}`, "--commit", "x"], "drop takes no --commit"],
    [["return", `pli_${"1".repeat(24)}`, "--branch", "main"], "--branch says where --commit is"],
    [["ask", "--to", "juno"], "--to is"],
    [["ask"], "--question <text>"],
    [["done", "--question", "A or B?"], "done takes no --question"],
    [["done"], "nothing was closed"],
    [["done", "--learned", "none"], "This turn is for no work"],
  ])("refuses %j with a usage line", async (args, message) => {
    const at = await setup();
    const answer = await at.run(at.juno, ...(args as string[]));
    expect(answer.code).toBe(1);
    expect(answer.text).toContain(message);
    expect(await at.store((storage) => readWorkLedger(storage).records.size)).toBe(0);
  });

  it("answers every refusal with --json as one JSON error on stdout (pli_2c43deb9)", async () => {
    const at = await setup();
    const record = await given(at);
    /** Runs one command and reads stdout as exactly one JSON value, with nothing on stderr. */
    const refused = async (agentId: string, ...args: string[]) => {
      const session = io(at.root);
      const code = await runWorkCommand(
        [...(await withOrigin(withLearned(args), at.root, caller(agentId))), "--json"],
        session.value,
        caller(agentId),
      );
      expect(session.stderr.join("")).toBe("");
      return { code, ...(JSON.parse(session.stdout.join("")) as object) };
    };
    const long = "x".repeat(241);
    const cases = [
      [at.juno, "assign", "--to", at.orin, "--title", long, "--done-when", "d"],
      [at.juno, "assign", "--to", at.orin, "--title", "t", "--done-when", long],
      [at.juno, "assign", "--to", at.orin, "--title", "t"],
      [at.juno, "assign", "--to", at.orin, "--title", "t", "--done-when", "d", "--bogus"],
      [at.juno, "assign", "--to", at.orin, "--title"],
      [at.juno, "close"],
    ];
    for (const [agentId, ...args] of cases)
      expect(await refused(agentId!, ...args), args.join(" ")).toMatchObject({
        code: 1,
        schemaVersion: 1,
        status: "failed",
        error: { code: "work_usage", message: expect.any(String) },
      });
    expect(
      await refused(
        at.juno,
        "assign",
        "--to",
        `agt_${"0".repeat(24)}`,
        "--title",
        "t",
        "--done-when",
        "d",
      ),
    ).toMatchObject({ code: 1, error: { code: "work_worker_unknown" } });
    expect(await refused(at.orin, "drop", record.itemId)).toMatchObject({
      code: 1,
      error: {
        code: "work_not_yours",
        // Orin holds it and may not drop it, so nobody else is named.
        message: "It is not your move on this work.",
      },
    });
  });

  it("keeps a refusal without --json as text with its usage on stderr", async () => {
    const at = await setup();
    const session = io(at.root);
    const args = ["assign", "--to", at.orin, "--title", "x".repeat(241), "--done-when", "d"];
    expect(await runWorkCommand(args, session.value, caller(at.juno))).toBe(1);
    expect(session.stdout.join("")).toBe("");
    const said = session.stderr.join("");
    expect(said).toContain("--title is one line of 1 to 240 characters.");
    expect(said).toContain("lervo work list [<item-id>] [--root <path>] [--json]");
  });

  it("keeps stderr empty under --json in a worktree whose main checkout keeps no store (pli_b8a1cd3b)", async () => {
    const main = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-work-unregistered-")));
    try {
      await mkdir(resolve(main, ".lervo"));
      await writeFile(resolve(main, ".lervo/project.yaml"), "name: app\n");
      const git = (...args: string[]) =>
        execute("git", [
          "-C",
          main,
          "-c",
          "user.name=T",
          "-c",
          "user.email=t@lervo.invalid",
          ...args,
        ]);
      await git("init", "-q", "--initial-branch", "main");
      await git("add", "-A");
      await git("commit", "-q", "-m", "base");
      // The warning is said once per worktree and process, so each run gets its own worktree.
      const run = async (side: string, ...extra: string[]) => {
        const worktree = `${main}-${side}`;
        await git("worktree", "add", "-q", "-b", side, worktree);
        const session = io(worktree);
        // The process's own stderr counts too: the warning once went there directly.
        const written = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
        let code: number;
        let direct: string;
        try {
          code = await runWorkCommand(["list", ...extra], session.value, {});
        } finally {
          direct = written.mock.calls.map(([chunk]) => String(chunk)).join("");
          written.mockRestore();
        }
        await rm(worktree, { recursive: true, force: true });
        return { code, stdout: session.stdout.join(""), stderr: session.stderr.join("") + direct };
      };
      const json = await run("json", "--json");
      expect(json.code).toBe(1);
      expect(json.stderr).toBe("");
      expect(JSON.parse(json.stdout)).toMatchObject({ status: "failed" });
      // Text callers are still told, through the command's own stderr.
      const text = await run("text");
      expect(text.code).toBe(1);
      expect(text.stderr).toContain("keeps no Lervo store");
    } finally {
      await rm(main, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    "refuses a lesson that cannot be kept before the change, as one error with --json (%s) or as text (pli_dcb45a59)",
    async (json) => {
      const at = await setup();
      const record = await given(at);
      const made = await at.committed("one");
      const session = io(at.root);
      const code = await runWorkCommand(
        ["done", "--commit", made, "--learned", "Fixed it.", ...(json ? ["--json"] : [])],
        session.value,
        caller(at.orin),
      );
      const stdout = session.stdout.join("");
      const stderr = session.stderr.join("");
      // Nothing is changed, and the reason says what to fix.
      expect(code, stdout + stderr).toBe(1);
      const said =
        "Nothing was changed: what you learned cannot be kept: it is under 40 characters, too short to say what was learned.";
      if (json) {
        expect(JSON.parse(stdout)).toMatchObject({
          error: { code: "work_learned_not_kept", message: expect.stringContaining(said) },
        });
      } else expect(stderr).toContain(said);
      expect(
        await at.store((storage) => readWorkLedger(storage).records.get(record.itemId)?.result),
      ).toBeNull();
    },
  );
});

describe("lervo work wait: a wait the agent hands Lervo (ADR-0730)", () => {
  /** Runs `lervo work wait` as Orin, with `--json` before the program. */
  async function wait(at: Setup, args: string[], startRunner?: StartRunner): Promise<Answer> {
    const session = io(at.root);
    const dash = args.indexOf("--");
    const head = dash < 0 ? args : args.slice(0, dash);
    const tail = dash < 0 ? [] : args.slice(dash);
    const code = await runWorkCommand(
      ["wait", ...head, "--json", ...tail],
      session.value,
      caller(at.orin),
      startRunner,
    );
    const output = session.stdout.join("");
    return {
      code,
      text: output + session.stderr.join(""),
      ...(output === "" ? {} : (JSON.parse(output) as object)),
    };
  }

  it("hands the turn's record a time, which holds it with its worker and lists it", async () => {
    const at = await setup();
    const record = await given(at);
    const answer = (await wait(at, ["--until", "2h"])) as Answer & {
      wait?: { itemId: string; on: string; until: string; output: string | null };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toMatchObject({ itemId: record.itemId, on: "time", output: null });
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toMatchObject({ on: "time", ended: null });
    const own = ownWork(ledger, record.worker as WorkAgent);
    expect(own.move).toEqual([]);
    expect(ownWorkText(own, record.worker as WorkAgent)).toBe(
      `Waiting:\n- ${record.itemId} "Write the parser": waits until ${answer.wait!.until}, as you handed Lervo\n`,
    );
  });

  it("makes the turn's record wait for another record with --for (ADR-0737)", async () => {
    const at = await setup();
    const record = await given(at);
    const release = await at.run(
      at.juno,
      "assign",
      "--to",
      at.juno,
      "--title",
      "Release the CLI",
      "--done-when",
      "It is published",
    );
    expect(release.code, release.text).toBe(0);
    const releaseId = release.record!.itemId;
    const answer = (await wait(at, ["--for", releaseId])) as Answer & {
      wait?: { itemId: string; on: string; forItemId: string };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toEqual({ itemId: record.itemId, on: "record", forItemId: releaseId });
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.records.get(record.itemId)?.after).toEqual([releaseId]);
    expect(ledger.causes.get(record.itemId)).toBe("waits_for");
    // It goes alone, and names a record.
    const usage = { code: 1, error: { code: "work_usage" } };
    expect(await wait(at, ["--for", releaseId, "--until", "2h"])).toMatchObject(usage);
    expect(await wait(at, ["--for", "nope"])).toMatchObject(usage);
  });

  it("runs the program apart, and its end calls the worker with how it ended", async () => {
    const at = await setup();
    const record = await given(at);
    let finished: Promise<number> | null = null;
    let request: HandedRunRequest | null = null;
    // The runner, in this process: it runs the program and writes the end to the real records.
    const inProcess: StartRunner = (directory) =>
      new Promise((resolve) => {
        finished = (async () => {
          request = await readJson<HandedRunRequest>(requestPath(directory));
          return runHandedProgram(directory, {
            now: () => new Date(),
            tell: (line) =>
              resolve(
                line === "started"
                  ? { ok: true, pid: process.pid, stop: () => undefined }
                  : { ok: false, code: line },
              ),
            end: (handed, exit) => writeHandedRunEnd(handed, exit, new Date()),
            endRetryMs: [50],
          });
        })();
      });
    const program = [process.execPath, "-e", "setTimeout(() => process.exit(4), 300)"];
    const answer = (await wait(
      at,
      ["--run", "--within", "90m", "--", ...program],
      inProcess,
    )) as Answer & {
      wait?: { on: string; output: string };
    };
    expect(answer.code, answer.text).toBe(0);
    expect(answer.wait).toMatchObject({ on: "run" });
    expect(answer.wait!.output).toMatch(/work-waits\/pli_\w+-\d+\/output\.log$/u);
    expect(request).toMatchObject({ itemId: record.itemId, program, cwd: at.root });
    const held = await at.store((storage) => readWorkLedger(storage));
    expect(held.waits.get(record.itemId)).toMatchObject({ on: "run", ended: null });
    expect(await finished).toBe(0);
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toMatchObject({
      ended: "met",
      exit: { exitCode: 4, signal: null },
    });
    const after = ledger.records.get(record.itemId)!;
    expect(after.callRevision).toBe(after.revision);
    expect(after).toMatchObject({ again: false });
  });

  it("starts nothing for work that is not the caller's move, and writes nothing when it cannot start", async () => {
    const at = await setup();
    const record = await given(at);
    let started = 0;
    const counting: StartRunner = async () => {
      started += 1;
      return { ok: false, code: "ENOENT" };
    };
    const session = io(at.root);
    const code = await runWorkCommand(
      ["wait", record.itemId, "--run", "--json", "--", "true"],
      session.value,
      caller(at.juno),
      counting,
    );
    expect(code).toBe(1);
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({
      error: { code: "work_not_yours" },
    });
    expect(started).toBe(0);
    const failed = await wait(at, ["--run", "--", "/nonexistent/program"], counting);
    expect(failed).toMatchObject({ code: 1, error: { code: "work_wait_not_started" } });
    expect(started).toBe(1);
    const ledger = await at.store((storage) => readWorkLedger(storage));
    expect(ledger.waits.get(record.itemId)).toBeUndefined();
  });

  it("refuses both forms at once, a program without --run, and times out of bounds", async () => {
    const at = await setup();
    await given(at);
    for (const args of [
      ["--run", "--until", "2h", "--", "true"],
      ["--run"],
      ["--until", "2h", "--", "true"],
      ["--until", "30s"],
      ["--until", "25h"],
      ["--until", "yesterday"],
      ["--run", "--within", "25h", "--", "true"],
    ])
      expect(await wait(at, args), args.join(" ")).toMatchObject({
        code: 1,
        error: { code: "work_usage" },
      });
    const session = io(at.root);
    expect(
      await runWorkCommand(["done", "--json", "--", "true"], session.value, caller(at.orin)),
    ).toBe(1);
    expect(JSON.parse(session.stdout.join(""))).toMatchObject({ error: { code: "work_usage" } });
  });
});

// pli_c4d9db32: a running turn was told a call without some of its words, and reads them here.
describe("the whole text of a call told in a shorter form", () => {
  it("is shown for the record while the session's turn keeps it, and refused with a code after", async () => {
    const at = await setup();
    const offers = new WorkOffers(workOffersDirectory(caller(at.juno)));
    const text = "[Lervo room] From Nari:\nAll of it.";
    const offer = {
      itemId: ROOT,
      revision: 1,
      shown: [],
      text,
      offeredAt: new Date().toISOString(),
    };
    await offers.offer(digest(at.juno), offer);
    await offers.take(digest(at.juno), () => "take", { waitMs: 2_000 });
    const notice = { ...offer, ownerWordsShown: [], whole: false, tells: false };
    await offers.shown(digest(at.juno), [notice], offer.offeredAt);
    expect(await offers.told(digest(at.juno))).toEqual([]);
    expect(await at.run(at.juno, "list", ROOT)).toMatchObject({
      code: 0,
      itemId: ROOT,
      text: expect.any(String),
    });
    const session = io(at.root);
    expect(await runWorkCommand(["list", ROOT], session.value, caller(at.juno))).toBe(0);
    expect(session.stdout.join("")).toBe(`${text}\n`);
    expect(await offers.told(digest(at.juno))).toMatchObject([{ itemId: ROOT, revision: 1 }]);
    // Another session's call is not this one's to read.
    expect(await at.run(at.orin, "list", ROOT)).toMatchObject({
      code: 1,
      error: { code: "work_call_not_kept" },
    });
    await offers.clear(digest(at.juno));
    expect(await at.run(at.juno, "list", ROOT)).toMatchObject({
      code: 1,
      error: {
        code: "work_call_not_kept",
        message: expect.stringContaining(`no call for ${ROOT} that this turn can still read`),
      },
    });
    expect(await at.run(at.juno, "list", "nothing")).toMatchObject({
      code: 1,
      error: { code: "work_usage" },
    });
  });
});
