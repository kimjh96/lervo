import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  foldWorkLedger,
  ownerStopped,
  retireParty,
  sha256,
  waitForBackground,
} from "@lervo/repository-knowledge";
import {
  capturePlanItem,
  moveWork,
  readAgentMemory,
  readWorkLedger,
  recordAgentMemory,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, vi } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { markMemoryShown } from "../src/agent-memory-seen.js";
import { runPlanCommand } from "../src/plan-command.js";
import { branchRefs, callerOfWork } from "../src/work-caller.js";
import { runWorkCommand } from "../src/work-command.js";
import { standsText } from "../src/work-command-text.js";
import { checkLearnedFirst } from "../src/work-learned-command.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";
import { ownWorkText } from "../src/work-command-text.js";
import { WorkOffers, workOffersDirectory } from "../src/work-turn-offers.js";
import { ownWork } from "../src/work-own-records.js";
import { readInstalledRuns } from "../src/work-installed-runs.js";
import {
  caller,
  CONVERSATION,
  io,
  memory,
  repository,
  sessionStateDirectory,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { digest, given, inWorktree, party, ROOT, setup } from "./work-command-fixture.js";

useSessionFixture();

const execute = promisify(execFile);

// The check a lesson gets before the change, wrapped so a test can write between it and the write.
vi.mock("../src/work-learned-command.js", async (original) => {
  const actual = await original<typeof import("../src/work-learned-command.js")>();
  return { ...actual, checkLearnedFirst: vi.fn(actual.checkLearnedFirst) };
});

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
        new Date("2026-12-06T07:00:00.000Z"),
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
