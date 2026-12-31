import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

import {
  forgetWrittenCheckout,
  noteWrittenCheckout,
  readWrittenRecord,
  updateWrittenRecord,
  writtenCheckoutsOf,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";
import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import {
  reviewWrittenAnswers,
  writtenAnswerPorts,
  type WrittenAnswerPorts,
} from "../src/written-answer-check.js";
import { reviewedLinesNow } from "../src/written-branch-lines.js";
import { checkoutReading } from "../src/written-checkout.js";
import { startWrittenCheck } from "../src/written-check.js";
import { lineHistoryAt } from "../src/written-correction-commit.js";
import {
  settleWrittenBreaksAtStop,
  unansweredBreaksAtStop,
  writtenSendBackWithinHook,
} from "../src/written-send-back-delivery.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { toldBy } from "./hook-delivery-fixture.js";
import { noteReachedCheckouts } from "../src/terminal-turn-reached-checkouts.js";
import { storeCommandIo } from "./knowledge-store-command-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";
import {
  broken,
  brokenOften,
  check,
  commit,
  listsOf,
  neverStopped,
  now,
  openAsk,
  recordsLockOf,
  recordsOf,
  removedAfterTest,
  repository,
  ROOM,
  session,
  states,
  useWrittenBreaksHome,
} from "./written-breaks-fixture.js";

useWrittenBreaksHome();
const minutesLater = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

/** Another worktree of `root`, on a branch from before the break, where the agent's turn ends. */
async function movedTo(root: string) {
  // A hook finds the repository of a linked worktree by its event store.
  await write(root, ".lervo/data/events.sqlite", "");
  const project = await readFile(resolve(root, ".lervo/project.yaml"), "utf8");
  const other = `${root}-other`;
  removedAfterTest(other);
  git(root, "worktree", "add", "--quiet", "-b", "next", other, "HEAD~1");
  await write(other, ".lervo/project.yaml", project);
  return { evidenceRoot: root, executionRoot: other };
}
/** Tells the breaks of `root` to its agent, which then moves on to another worktree. */
async function toldAndMoved() {
  const { root, checkout } = await broken();
  expect(
    await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
  ).not.toBeNull();
  return { root, checkout, elsewhere: await movedTo(root) };
}
const change = (root: string, fields: Partial<WrittenBreak>) =>
  updateWrittenRecord(
    root,
    root,
    (current) => ({
      record: { ...current!, breaks: current!.breaks.map((item) => ({ ...item, ...fields })) },
      result: undefined,
    }),
    { waitMs: 1_000 },
  );
const breaksOf = async (root: string) => (await readWrittenRecord(root, root))!.breaks;

describe("a turn that ends in another checkout than its breaks (ADR-1123)", () => {
  it("is held for them, with the checkout to answer in, and sees them corrected there", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const [item] = await breaksOf(root);
    const held = await unansweredBreaksAtStop(elsewhere, session, now);
    expect(held).toContain(`In the checkout ${root}, which this turn has left`);
    expect(held).toContain(`[${item!.id}]`);
    await settleWrittenBreaksAtStop(elsewhere, session, false, now);
    expect(await states(root)).toEqual(["unanswered"]);
    await commit(root, "wait(SETTLE_MS);");
    expect(await unansweredBreaksAtStop(elsewhere, session, now)).toBeNull();
    expect(await settleWrittenBreaksAtStop(elsewhere, session, false, minutesLater(1))).toEqual({
      others: [],
      failures: [],
    });
    expect(await states(root)).toEqual(["corrected_later"]);
    expect(await writtenCheckoutsOf(root, session)).toEqual([]);
  });

  it("is not held for the breaks of another session", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const other = { ...session, providerSessionId: "session-2" };
    expect(await unansweredBreaksAtStop(elsewhere, other, now)).toBeNull();
    await settleWrittenBreaksAtStop(elsewhere, other, false, now);
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("is held for a break another session's check found, once this session was told of it", async () => {
    const { root, checkout } = await broken();
    const told = { ...session, providerSessionId: "session-2" };
    await writtenSendBackWithinHook(checkout, told, now, ROOM, () => true);
    const held = await unansweredBreaksAtStop(await movedTo(root), told, now);
    expect(held).toContain(`In the checkout ${root}, which this turn has left`);
  });

  it("is held for a break found after it left, which no call told", async () => {
    const { root } = await broken();
    const held = await unansweredBreaksAtStop(await movedTo(root), session, now);
    expect(held).toContain(`In the checkout ${root}, which this turn has left`);
    expect(await states(root)).toEqual(["delivered"]);
  });

  it("names at most ten of all its checkouts and counts the rest", async () => {
    const { root, checkout } = await brokenOften(14);
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const held = (await unansweredBreaksAtStop(await movedTo(root), session, now))!;
    expect(held.match(/\[break-\d+\]/gu)).toHaveLength(10);
    expect(held).toContain("4 more are asked about at a later turn's end.");
  });

  it("checks the commits and answers left there, in a process that goes on", async () => {
    const { root, elsewhere } = await toldAndMoved();
    await commit(root, "wait(500); // again");
    const io = { cwd: elsewhere.executionRoot, answer: () => undefined, stderr: () => undefined };
    await writtenTextAtStop(io, "claude", session.providerSessionId, openAsk, false);
    const head = git(root, "rev-parse", "HEAD").trim();
    const last = async () =>
      (await readWrittenRecord(root, root))!.commits.find(({ hash }) => hash === head)?.state;
    await expect.poll(last, { timeout: 5_000 }).toBe("done");
    await updateWrittenRecord(root, root, () => ({ record: null, result: null }), { waitMs: 2000 });
  });

  /** A repository no check has looked at, and another worktree of it. */
  async function twoCheckouts() {
    const root = await repository();
    await commit(root, "first();");
    return { root, other: (await movedTo(root)).executionRoot };
  }
  /** What the pre-tool hook notes of a command that commits in `directory`, from `from`. */
  const noteCommitIn = (directory: string, from: string, by = session) =>
    noteReachedCheckouts({
      ...by,
      workingDirectory: from,
      calls: [{ kind: "action", action: "commit", directory }],
      now: new Date(),
    });
  /** What it notes of a program that `by` runs from `from` and that names a file of `directory`. */
  const notePassing = (directory: string, from: string, by: typeof session) =>
    noteReachedCheckouts({
      ...by,
      workingDirectory: from,
      calls: [{ kind: "write", paths: [resolve(directory, "src/a.ts")], possible: true }],
      now: new Date(),
    });
  const passer = { ...session, providerSessionId: "session-2" };
  const endTurnIn = async (cwd: string, looked = true, by = session) => {
    const said: string[] = [];
    const stderr = (line: string) => void said.push(line);
    const io = { cwd, answer: () => undefined, stderr };
    await writtenTextAtStop(io, by.provider, by.providerSessionId, openAsk, false);
    // The check goes on after the answer; the test's folder is removed only once it has written.
    if (looked)
      await expect.poll(() => readWrittenRecord(cwd, cwd), { timeout: 5_000 }).not.toBeNull();
    await updateWrittenRecord(cwd, cwd, () => ({ record: null, result: null }), { waitMs: 2_000 });
    return said.join("");
  };

  it("judges what a command committed in a checkout no call ran in (ADR-1156)", async () => {
    const { root, other } = await twoCheckouts();
    await noteCommitIn(other, root);
    await commit(other, "wait(500);");
    const head = git(other, "rev-parse", "HEAD").trim();
    expect(await endTurnIn(root)).toBe("");
    const checkout = await realpath(other);
    const judged = async () => (await readWrittenRecord(root, checkout))?.commits;
    await expect
      .poll(judged, { timeout: 5_000 })
      .toMatchObject([{ hash: head, state: "done", unread: false }]);
    expect((await readWrittenRecord(root, checkout))!.breaks).toHaveLength(1);
    expect(await writtenCheckoutsOf(root, session)).toEqual([checkout]);
    await noteWrittenCheckout(root, session, checkout, { waitMs: 2_000 });
  });

  it("judges it too when the first call that runs there comes after the commit", async () => {
    const { root, other } = await twoCheckouts();
    await commit(other, "before();");
    await setTimeout(1_100); // the log of HEAD keeps whole seconds
    await noteCommitIn(other, root);
    await commit(other, "wait(500);");
    const head = git(other, "rev-parse", "HEAD").trim();
    const checkout = await realpath(other);
    const roots = Promise.resolve({ evidenceRoot: root, executionRoot: checkout });
    expect(await startWrittenCheck(roots, session, openAsk, neverStopped)).toBe("finished");
    const kept = (await readWrittenRecord(root, checkout))!;
    expect(kept.commits.map(({ hash }) => hash)).toEqual([head]);
  });

  /** `passer` ends its turn first after `session` committed a break in `other`. */
  async function foundByPasser() {
    const { root, other } = await twoCheckouts();
    await noteCommitIn(other, other);
    await notePassing(other, root, passer);
    await commit(other, "wait(500);");
    expect(await endTurnIn(root, true, passer)).toBe("");
    const checkout = await realpath(other);
    const found = async () => (await readWrittenRecord(root, checkout))?.commits[0]?.state;
    await expect.poll(found, { timeout: 5_000 }).toBe("done");
    await updateWrittenRecord(root, checkout, () => ({ record: null, result: null }), {
      waitMs: 2_000,
    });
    return { root, checkout };
  }

  it("asks a break of who committed, not of a session that passed there and ended first", async () => {
    const { root, checkout } = await foundByPasser();
    await endTurnIn(root, true, passer); // the break stands untold when it ends its next turn
    expect(await writtenCheckoutsOf(root, passer)).toEqual([]);
    const elsewhere = { evidenceRoot: root, executionRoot: root };
    expect(await unansweredBreaksAtStop(elsewhere, passer, now)).toBeNull();
    const there = { evidenceRoot: root, executionRoot: checkout };
    expect(
      await toldBy(writtenSendBackWithinHook(there, session, now, ROOM, () => true)),
    ).not.toBeNull();
  });

  it("has who committed there and left follow a break another session's check found", async () => {
    const { root, checkout } = await foundByPasser();
    await endTurnIn(root);
    expect(await writtenCheckoutsOf(root, session)).toEqual([checkout]);
    const held = await unansweredBreaksAtStop(
      { evidenceRoot: root, executionRoot: root },
      session,
      now,
    );
    expect(held).toContain(`In the checkout ${checkout}, which this turn has left`);
  });

  it("keeps a commit new when a session without notes looks there first", async () => {
    const { root, other } = await twoCheckouts();
    await noteCommitIn(other, root);
    await commit(other, "wait(500);");
    const head = git(other, "rev-parse", "HEAD").trim();
    const checkout = await realpath(other);
    const roots = Promise.resolve({ evidenceRoot: root, executionRoot: checkout });
    expect(await startWrittenCheck(roots, passer, openAsk, neverStopped)).toBe("finished");
    expect((await readWrittenRecord(root, checkout))!.commits).toMatchObject([
      { hash: head, state: "done" },
    ]);
  });

  it("ends the turn, and says so, when the notes of its checkouts cannot be read", async () => {
    const { root, other } = await twoCheckouts();
    await noteCommitIn(other, root);
    const notes = resolve(root, ".lervo/state/terminal-integration/turn-reached");
    for (const name of await readdir(notes)) await writeFile(resolve(notes, name), "{\n");
    expect(await endTurnIn(root, false)).toContain("written_breaks_unsettled");
    expect(await readWrittenRecord(root, root)).toBeNull();
  });

  it("says so, before and after its answer, when the list of its checkouts cannot be read", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const kept = listsOf(root);
    for (const name of await readdir(kept)) await writeFile(resolve(kept, name), "{");
    const held = await unansweredBreaksAtStop(elsewhere, session, now);
    expect(held).toContain("written_breaks_unchecked");
    const said: string[] = [];
    const io = { cwd: elsewhere.executionRoot, stderr: (line: string) => void said.push(line) };
    await writtenTextAtStop(io, "claude", session.providerSessionId, openAsk, false);
    expect(said.join("")).toContain("written_breaks_unsettled");
    expect(said.join("")).not.toContain(root);
  });
});

/** Copies the breaks of `root` to the records of `checkouts`, each under IDs of its own. */
async function brokenIn(root: string, checkouts: Record<string, string>) {
  const record = (await readWrittenRecord(root, root))!;
  for (const [name, checkout] of Object.entries(checkouts)) {
    const breaks = record.breaks.map((item) => ({ ...item, id: `${name}-${item.id}` }));
    await updateWrittenRecord(
      root,
      checkout,
      () => ({ record: { ...record, checkout, breaks }, result: undefined }),
      { waitMs: 1_000 },
    );
    await noteWrittenCheckout(root, session, checkout, { waitMs: 1_000 });
  }
}

describe("a turn's end over several checkouts with breaks (ADR-1123)", () => {
  it("names ten over all of them, not ten of each", async () => {
    const { root, checkout } = await brokenOften(8);
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const elsewhere = await movedTo(root);
    await brokenIn(root, { second: `${root}-second` });
    const held = (await unansweredBreaksAtStop(elsewhere, session, now))!;
    expect(held.match(/\[(?:second-)?break-\d+\]/gu)).toHaveLength(10);
    expect(held).toContain("6 more are asked about at a later turn's end.");
  });

  it("takes back what it marked in every checkout when a later one cannot be read", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const [second, third] = [`${root}-second`, `${root}-third`];
    await brokenIn(root, { second, third });
    const kept = recordsOf(root);
    const holding = async (checkout: string) => {
      for (const name of await readdir(kept)) {
        const text = await readFile(resolve(kept, name), "utf8");
        if ((JSON.parse(text) as { checkout: string }).checkout === checkout)
          return resolve(kept, name);
      }
      throw new Error(`No record of ${checkout}.`);
    };
    const path = await holding(third);
    await rename(path, `${path}.whole`);
    await writeFile(path, "{");
    const held = await unansweredBreaksAtStop(elsewhere, session, now);
    expect(held).toContain("written_breaks_unchecked");
    for (const checkout of [root, second])
      expect((await readWrittenRecord(root, checkout))!.breaks[0], checkout).not.toHaveProperty(
        "askedAt",
      );
    await rename(`${path}.whole`, path);
    const again = (await unansweredBreaksAtStop(elsewhere, session, now))!;
    expect(again.match(/In the checkout /gu)).toHaveLength(3);
  });

  it("says that a checkout could not be settled, and settles the others", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const kept = recordsOf(root);
    const [name] = await readdir(kept);
    await writeFile(resolve(kept, name!), "{");
    const { others, failures } = await settleWrittenBreaksAtStop(elsewhere, session, false, now);
    expect(failures).toHaveLength(1);
    expect(others.map(({ executionRoot }) => executionRoot)).toEqual([root]);
    expect(await writtenCheckoutsOf(root, session)).toEqual([root]);
  });
});

describe("a break found while a turn's end looks (ADR-1123)", () => {
  /** Waits until `held` is true, for at most a second. */
  const until = (held: () => Promise<boolean>) => expect.poll(held, { timeout: 1_000 }).toBe(true);

  it("keeps its checkout on the list when it is found after the end saw none", async () => {
    const { root, checkout } = await broken();
    const found = (await readWrittenRecord(root, root))!;
    const withBreaks = (breaks: WrittenBreak[]) =>
      updateWrittenRecord(root, root, () => ({ record: { ...found, breaks }, result: undefined }), {
        waitMs: 1_000,
      });
    await withBreaks([]);
    let settled: Promise<unknown> = Promise.resolve();
    // Holds the list's lock: the end reads the record, and waits here to take the checkout out.
    await forgetWrittenCheckout(root, session, root, {
      waitMs: 1_000,
      nothingLeft: async () => {
        settled = settleWrittenBreaksAtStop(checkout, session, false, now);
        await setTimeout(60);
        await withBreaks(found.breaks);
        return false;
      },
    });
    await settled;
    expect(await writtenCheckoutsOf(root, session)).toEqual([root]);
  });

  it("puts its checkout back when an end took it out before the break was recorded", async () => {
    const root = await repository();
    await check(root);
    await commit(root, "wait(500);");
    const noted = async () => (await writtenCheckoutsOf(root, session)).includes(root);
    let end: Promise<unknown> = Promise.resolve();
    const lock = recordsLockOf(root);
    const { ask } = await openAsk();
    const slowAsk = async () => ({
      judge: { provider: "claude" as const, model: "sonnet" },
      ask: async (call: { stage: string }) => {
        if (call.stage === "check") {
          let holds = () => undefined as void;
          const held = new Promise<void>((done) => (holds = done));
          // Keeps the break from being recorded until the end took the noted checkout out.
          end = withSqliteFileLock(
            lock,
            async () => {
              holds();
              await until(noted);
              const options = { waitMs: 1_000, nothingLeft: async () => true };
              await forgetWrittenCheckout(root, session, root, options);
            },
            { waitMs: 1_000 },
          );
          await held;
        }
        return ask(call);
      },
    });
    const roots = Promise.resolve({ evidenceRoot: root, executionRoot: root });
    expect(await startWrittenCheck(roots, session, slowAsk, neverStopped)).toBe("finished");
    await end;
    expect(await states(root)).toEqual(["undelivered"]);
    expect(await noted()).toBe(true);
  });
});

describe("a checkout that was removed with a break told there (ADR-1123)", () => {
  /** A break told in a linked worktree, which was removed; its branch still holds the line. */
  async function removedAfterTold() {
    const { root, checkout } = await broken();
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const [item] = await breaksOf(root);
    const gone = `${root}-gone`;
    await brokenIn(root, { gone });
    // The main checkout has nothing to follow, and moves off the branch that holds the line.
    await updateWrittenRecord(
      root,
      root,
      (current) => ({ record: { ...current!, breaks: [] }, result: undefined }),
      { waitMs: 1_000 },
    );
    git(root, "checkout", "--quiet", "-b", "next", "HEAD~1");
    const id = `gone-${item!.id}`;
    const broke = async () => (await readWrittenRecord(root, gone))!.breaks[0]!;
    return { root, checkout, gone, id, broke };
  }

  it("is known only from a folder that is not there, never from one that cannot be looked at", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-written-checkout-"));
    removedAfterTest(root);
    const closed = resolve(root, "closed");
    const inside = resolve(closed, "checkout");
    await mkdir(inside, { recursive: true });
    await chmod(closed, 0);
    try {
      const looked = await checkoutReading({ evidenceRoot: root, executionRoot: inside });
      expect(looked).toEqual({ root: inside, removed: false });
    } finally {
      await chmod(closed, 0o700);
    }
    await rm(inside, { recursive: true });
    const looked = await checkoutReading({ evidenceRoot: root, executionRoot: inside });
    expect(looked).toEqual({ root, removed: true });
  });

  it("is still asked about, by the branch that holds the line", async () => {
    const { checkout, gone, id } = await removedAfterTold();
    const held = await unansweredBreaksAtStop(checkout, session, now);
    expect(held).toContain(`In the checkout ${gone}, which was removed`);
    expect(held).toContain(`[${id}]`);
    expect(held).toContain("on branch main");
  });

  it("is asked about though the main checkout holds a change of the file not committed", async () => {
    const { root, checkout, id } = await removedAfterTold();
    git(root, "checkout", "--quiet", "main");
    await write(root, "src/a.ts", "wait(SETTLE_MS);\n");
    expect(await unansweredBreaksAtStop(checkout, session, now)).toContain(`[${id}]`);
  });

  it("is answered from the folder the agent works in, and reviewed from there", async () => {
    const { root, gone, id, broke } = await removedAfterTold();
    const io = storeCommandIo(root);
    const words = ["--not-a-break", "It is a test.", "--see", "src/a.ts"];
    await write(root, "src/a.ts", "other();\n");
    expect(
      await runCli(["knowledge", "rules", "answer", id, ...words], io.value),
      io.stderr.join(""),
    ).toBe(0);
    expect((await broke()).answer).toMatchObject({ kind: "not_a_break", see: ["src/a.ts"] });
    const asked: unknown[] = [];
    const rulesReadIn: string[] = [];
    const input = { evidenceRoot: root, executionRoot: gone, ...session };
    const ask = async ({ request }: { request: unknown }) => {
      asked.push(request);
      const value = { schemaVersion: 1, reason: "It is.", words: "Do not embed", verdict: "break" };
      return { status: "answered" as const, value };
    };
    const openAnswerAsk = async () => ({ judge: { provider: "claude", model: "sonnet" }, ask });
    await reviewWrittenAnswers(input, {
      ...writtenAnswerPorts,
      rules: (roots) => {
        rulesReadIn.push(roots.executionRoot);
        return writtenAnswerPorts.rules(roots);
      },
      openAsk: openAnswerAsk as unknown as WrittenAnswerPorts["openAsk"],
    });
    expect(rulesReadIn).toEqual([root]);
    expect(asked).toMatchObject([
      { untrustedFile: { text: "wait(500);\n" }, untrustedShown: [{ text: "other();\n" }] },
    ]);
    expect((await broke()).tellAgain).toBe("upheld");
  });

  it("is seen corrected on its branch, and leaves the session's list", async () => {
    const { root, checkout, gone, broke } = await removedAfterTold();
    git(root, "checkout", "--quiet", "main");
    await commit(root, "wait(SETTLE_MS);");
    await settleWrittenBreaksAtStop(checkout, session, false, minutesLater(1));
    expect((await broke()).goneAt).toBe(minutesLater(1).toISOString());
    expect(await writtenCheckoutsOf(root, session)).not.toContain(gone);
  });

  it("says that a record could not be read instead of that no break has the ID", async () => {
    const { root } = await toldAndMoved();
    const kept = recordsOf(root);
    await writeFile(resolve(kept, `${"0".repeat(32)}.json`), "{");
    const io = storeCommandIo(root);
    const args = ["knowledge", "rules", "answer", "none", "--corrected", "It is named."];
    expect(await runCli(args, io.value)).toBe(1);
    expect(io.stderr.join("")).toContain("written_answer_breaks_unread");
    await rm(resolve(kept, `${"0".repeat(32)}.json`));
  });
});

describe("a break that no tool call can tell any more (ADR-1123)", () => {
  it.each([
    ["found after the agent left its branch", {}, ["unanswered"]],
    [
      "to be told once more",
      { deliveredAt: now.toISOString(), tellAgain: "upheld" as const },
      ["unanswered"],
    ],
  ])("is told at the turn's end: one %s", async (_name, fields, after) => {
    const { root, checkout } = await broken();
    await change(root, fields);
    git(root, "checkout", "--quiet", "-b", "next", "HEAD~1");
    expect(
      await toldBy(writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)),
    ).toBeNull();
    const held = await unansweredBreaksAtStop(checkout, session, minutesLater(1));
    expect(held).toContain('on branch main: "wait(500)"');
    expect(await states(root)).toEqual(["delivered"]);
    await settleWrittenBreaksAtStop(checkout, session, false, minutesLater(2));
    expect(await states(root)).toEqual(after);
  });

  it("is gone before it was told once its branch corrected it", async () => {
    const { root, checkout } = await broken();
    await commit(root, "wait(SETTLE_MS);");
    git(root, "checkout", "--quiet", "-b", "next", "HEAD~2");
    expect(await unansweredBreaksAtStop(checkout, session, now)).toBeNull();
    await settleWrittenBreaksAtStop(checkout, session, false, now);
    expect(await states(root)).toEqual(["gone_before_delivery"]);
  });
});

describe("a correction that stands on another branch (ADR-1123)", () => {
  /** The told break of a branch left behind, and the ways to answer for it. */
  async function leftBehind() {
    const { root, checkout } = await broken();
    await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true);
    const [item] = await breaksOf(root);
    git(root, "checkout", "--quiet", "-b", "next", "HEAD~1");
    await commit(root, "wait(SETTLE_MS);");
    const answer = async (...args: string[]) => {
      const io = storeCommandIo(root);
      const all = [
        "knowledge",
        "rules",
        "answer",
        item!.id,
        "--corrected",
        "It is named.",
        ...args,
      ];
      return { code: await runCli(all, io.value), error: io.stderr.join("") };
    };
    return { root, answer };
  }

  it("is reviewed as the named commit holds the file", async () => {
    const { root, answer } = await leftBehind();
    expect(await answer("--in", "next")).toEqual({ code: 0, error: "" });
    const head = git(root, "rev-parse", "next").trim();
    const items = await breaksOf(root);
    expect(items[0]!.answer).toMatchObject({ kind: "corrected", correctedIn: head });
    const look = await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, items);
    expect(look.presence(items[0]!)).toBe("present");
    expect(look.revisionText(items[0]!)).toBe("wait(SETTLE_MS);\n");
    expect(look.writtenText(items[0]!)).toBe("wait(500);\n");
    // Without the commit, the review reads the branch that was left.
    expect((await answer()).code).toBe(0);
    const again = await breaksOf(root);
    const left = await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, again);
    expect(left.revisionText(again[0]!)).toBe("wait(500);\n");
  });

  it("is reviewed with an empty file where the named commit has none, never read as corrected", async () => {
    const { root, answer } = await leftBehind();
    git(root, "rm", "--quiet", "src/a.ts");
    git(root, "commit", "--quiet", "-m", "chore: remove");
    expect((await answer("--in", "HEAD")).code).toBe(0);
    const items = await breaksOf(root);
    const look = await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, items);
    expect([look.presence(items[0]!), look.revisionText(items[0]!)]).toEqual(["present", ""]);
  });

  it("waits where Git no longer has the named commit", async () => {
    const { root, answer } = await leftBehind();
    await answer("--in", "next");
    const items = (await breaksOf(root)).map((item) => ({
      ...item,
      answer: { ...item.answer!, correctedIn: "f".repeat(40) },
    }));
    expect(
      (await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, items)).presence(
        items[0]!,
      ),
    ).toBe("not_looked");
  });

  it("refuses a commit whose history did not change the file after the break", async () => {
    const { root, answer } = await leftBehind();
    git(root, "checkout", "--quiet", "-b", "aside", "main~1");
    await write(root, "src/b.ts", "other();\n");
    git(root, "add", "src/b.ts");
    git(root, "commit", "--quiet", "-m", "chore: write another file");
    expect((await answer("--in", "aside")).error).toContain("written_answer_commit_file_unchanged");
    git(root, "merge", "--quiet", "next");
    expect((await answer("--in", "aside")).code).toBe(0);
  });

  it("refuses a commit whose only change to the file is older than the break", async () => {
    const { root, answer } = await leftBehind();
    git(root, "checkout", "--quiet", "-b", "aside", "main~1");
    await write(root, "src/a.ts", "other();\n");
    git(root, "add", "src/a.ts");
    process.env.GIT_COMMITTER_DATE = "2020-01-01T00:00:00Z";
    try {
      git(root, "commit", "--quiet", "-m", "chore: write it long ago");
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    expect((await answer("--in", "aside")).error).toContain("written_answer_commit_file_unchanged");
  });

  /** What a review is told of the line's history in the commit an answer names. */
  async function reviewedHistories() {
    const { root, answer } = await leftBehind();
    const historyAt = async (name: string) => {
      expect(await answer("--in", name)).toEqual({ code: 0, error: "" });
      const items = await breaksOf(root);
      const checkout = { evidenceRoot: root, executionRoot: root };
      return (await reviewedLinesNow(checkout, items)).lineHistory(items[0]!);
    };
    return { root, historyAt };
  }

  it("is reviewed knowing whether the line ever stood in the named commit's history", async () => {
    const { root, historyAt } = await reviewedHistories();
    expect(await historyAt("next")).toBe("never_stood");
    // The same line made anew there, and then taken out.
    await commit(root, "wait(500);");
    await commit(root, "wait(SOON_MS);");
    expect(await historyAt("next")).toBe("stood");
    git(root, "checkout", "--quiet", "-b", "after", "main");
    await commit(root, "wait(SETTLE_MS);");
    expect(await historyAt("after")).toBe("stood");
    // The file was changed since, and the line of the break's own commit still stands there.
    git(root, "checkout", "--quiet", "-b", "kept", "main");
    await commit(root, "wait(500);\nother();");
    expect(await historyAt("kept")).toBe("stood");
  });

  it("is reviewed without taking the same words elsewhere, or a merge that left them out, for the line", async () => {
    const { root, historyAt } = await reviewedHistories();
    git(root, "checkout", "--quiet", "-b", "elsewhere", "main~1");
    await commit(root, "unrelated(); // not a wait(500); of its own");
    await commit(root, "unrelated();");
    expect(await historyAt("elsewhere")).toBe("never_stood");
    git(root, "checkout", "--quiet", "-b", "ours", "main~1");
    await commit(root, "main();");
    git(root, "merge", "--quiet", "--strategy", "ours", "--message", "chore: keep ours", "main");
    expect(await historyAt("ours")).toBe("unknown");
    // A correction after that commit came is one, whatever the merges around it.
    git(root, "checkout", "--quiet", "-b", "fixed", "main");
    await commit(root, "wait(SETTLE_MS);");
    git(root, "checkout", "--quiet", "-b", "merged", "main~1");
    git(root, "merge", "--quiet", "--no-ff", "--message", "chore: take the fix", "fixed");
    expect(await historyAt("merged")).toBe("stood");
  });

  it.each([
    ["a comment after it, then taken out", "wait(500);", "wait(500); // slow", ""],
    ["a word before it, then taken out", "wait(500);", "await wait(500);", ""],
    [
      "a condition around it, then named",
      "wait(500);",
      "if (slow) { wait(500); }",
      "if (slow) { wait(S); }",
    ],
    [
      "two lines, words after them, then other lines",
      "wait(500,\n  then);",
      "wait(500,\n  then); // slow",
      "wait(S);",
    ],
    [
      "two lines, one of them changed",
      "wait(500,\n  then);",
      "wait(500,\n  next);",
      "wait(500,\n  next);",
    ],
  ])("sees that the line stood through a change that gave it %s", async (_, line, grown, last) => {
    const { root } = await leftBehind();
    git(root, "checkout", "--quiet", "-b", "grown", "main~1");
    await commit(root, `top();\n${line}\nend();`);
    const wrote = git(root, "rev-parse", "HEAD").trim();
    await commit(root, `top();\n${grown}\nend();`);
    if (last !== grown) await commit(root, `top();\n${last}\nend();`);
    const place = { commit: wrote, path: "src/a.ts", quote: line };
    expect(await lineHistoryAt(root, place, "grown")).toBe("stood");
  });

  it("does not take a change beside several lines for one of them, where a merge left them out", async () => {
    const { root } = await leftBehind();
    git(root, "checkout", "--quiet", "-b", "beside", "main~1");
    await commit(root, "a();\nwait(500,\n  then);\nb();\nend();");
    const wrote = git(root, "rev-parse", "HEAD").trim();
    git(root, "branch", "other");
    await commit(root, "a2();\nwait(500,\n  then);\nb2();\nend();");
    git(root, "checkout", "--quiet", "other");
    await commit(root, "a();\nwait(500,\n  then);\nb();\nend2();");
    git(root, "merge", "--quiet", "--no-commit", "--strategy", "ours", "beside");
    await commit(root, "a2();\nb2();\nend2();");
    const place = { commit: wrote, path: "src/a.ts", quote: "wait(500,\n  then);" };
    expect(git(root, "rev-list", "--count", "--merges", "HEAD").trim()).toBe("1");
    expect(await lineHistoryAt(root, place, "other")).toBe("unknown");
  });

  it("does not take one of several lines, or the lines apart, for all of them", async () => {
    const { root } = await leftBehind();
    git(root, "checkout", "--quiet", "-b", "several", "main~1");
    await commit(root, "wait(500,\n  then);");
    const place = {
      commit: git(root, "rev-parse", "HEAD").trim(),
      path: "src/a.ts",
      quote: "wait(500,\n  then);",
    };
    git(root, "checkout", "--quiet", "-b", "apart", "main~1");
    await commit(root, "other(\n  then);");
    await commit(root, "wait(500,\nother(\n  then);");
    await commit(root, "other();");
    expect(await lineHistoryAt(root, place, "apart")).toBe("never_stood");
  });

  it("tells a long line by all of it, not by how it starts", async () => {
    const { root } = await leftBehind();
    const start = "// a long line of prose ".repeat(40);
    git(root, "checkout", "--quiet", "-b", "long", "main~1");
    await commit(root, `${start}wait(700);`);
    const wrote = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "--quiet", "-b", "short", "main~1");
    await commit(root, `${start}wait(700).then(other);`);
    const place = { commit: wrote, path: "src/a.ts", quote: "wait(700)" };
    expect(await lineHistoryAt(root, place, "short")).toBe("never_stood");
    expect(await lineHistoryAt(root, place, "long")).toBe("stood");
  });

  it("is reviewed with an unknown history where Git gives no answer", async () => {
    const { root, historyAt } = await reviewedHistories();
    await historyAt("next");
    const [item] = await breaksOf(root);
    const missing = { ...item!, answer: { ...item!.answer!, correctedIn: "0".repeat(40) } };
    const look = await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, [missing]);
    expect(look.lineHistory(missing)).toBe("unknown");
  });

  it("takes HEAD for the commit of the folder the agent answers in", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const [item] = await breaksOf(root);
    const other = elsewhere.executionRoot;
    await commit(other, "wait(SETTLE_MS);");
    const io = storeCommandIo(other);
    const args = [
      "knowledge",
      "rules",
      "answer",
      item!.id,
      "--corrected",
      "Named.",
      "--in",
      "HEAD",
    ];
    expect(await runCli(args, io.value), io.stderr.join("")).toBe(0);
    const correctedIn = git(other, "rev-parse", "HEAD").trim();
    expect((await breaksOf(root))[0]!.answer).toMatchObject({ kind: "corrected", correctedIn });
  });

  it("refuses a commit that Git has not, the one that wrote the break, and one before it", async () => {
    const { root, answer } = await leftBehind();
    expect((await answer("--in", "nowhere")).error).toContain("written_answer_commit_unknown");
    for (const name of ["main", "main~1"])
      expect((await answer("--in", name)).error, name).toContain(
        "written_answer_commit_before_break",
      );
    const io = storeCommandIo(root);
    const [item] = await breaksOf(root);
    const args = ["knowledge", "rules", "answer", item!.id, "--not-a-break", "No.", "--in", "next"];
    expect(await runCli(args, io.value)).toBe(1);
    expect(io.stderr.join("")).toContain("--in goes with --corrected");
    expect(await states(root)).toEqual(["delivered"]);
  });
});
