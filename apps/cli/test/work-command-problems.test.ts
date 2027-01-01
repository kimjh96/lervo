import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { answeredKey, EMPTY_WORK_LEDGER, type WorkRecord } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { keptWordsFor } from "../src/work-move-words.js";
import { problemsOf } from "../src/work-problem-reason.js";
import {
  KEPT_EXCHANGES,
  keepWorkWords,
  persistWorkWords,
  readWorkWords,
  wordsFile,
  workWordsDirectory,
} from "../src/work-words-store.js";
import { caller, io, memory, useSessionFixture } from "./agent-session-fixture.js";

import { given, party, ROOT, setup } from "./work-command-fixture.js";

useSessionFixture();

describe("lervo work (ADR-0700)", () => {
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
});
