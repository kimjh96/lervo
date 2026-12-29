import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  readWrittenRecord,
  updateWrittenRecord,
  writtenCheckoutsOf,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runCli } from "../src/main.js";
import { reviewedLinesNow } from "../src/written-branch-lines.js";
import {
  settleWrittenBreaksAtStop,
  unansweredBreaksAtStop,
  writtenSendBackWithinHook,
} from "../src/written-send-back-delivery.js";
import { writtenTextAtStop } from "../src/written-text-stop.js";
import { storeCommandIo } from "./knowledge-store-command-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";
import {
  broken,
  brokenOften,
  commit,
  now,
  openAsk,
  removedAfterTest,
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
  expect(await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)).not.toBeNull();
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
    expect(held).toContain(`\`--root ${root}\``);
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

  it("says so, before and after its answer, when the list of its checkouts cannot be read", async () => {
    const { root, elsewhere } = await toldAndMoved();
    const kept = resolve(root, ".lervo/state/knowledge/written-sessions");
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
    expect(await writtenSendBackWithinHook(checkout, session, now, ROOM, () => true)).toBeNull();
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
    const look = await reviewedLinesNow(root, items);
    expect(look.presence(items[0]!)).toBe("present");
    expect(look.revisionText(items[0]!)).toBe("wait(SETTLE_MS);\n");
    expect(look.writtenText(items[0]!)).toBe("wait(500);\n");
    // Without the commit, the review reads the branch that was left.
    expect((await answer()).code).toBe(0);
    const again = await breaksOf(root);
    const left = await reviewedLinesNow(root, again);
    expect(left.revisionText(again[0]!)).toBe("wait(500);\n");
  });

  it("is reviewed with an empty file where the named commit has none, never read as corrected", async () => {
    const { root, answer } = await leftBehind();
    git(root, "rm", "--quiet", "src/a.ts");
    git(root, "commit", "--quiet", "-m", "chore: remove");
    expect((await answer("--in", "HEAD")).code).toBe(0);
    const items = await breaksOf(root);
    const look = await reviewedLinesNow(root, items);
    expect([look.presence(items[0]!), look.revisionText(items[0]!)]).toEqual(["present", ""]);
  });

  it("waits where Git no longer has the named commit", async () => {
    const { root, answer } = await leftBehind();
    await answer("--in", "next");
    const items = (await breaksOf(root)).map((item) => ({
      ...item,
      answer: { ...item.answer!, correctedIn: "f".repeat(40) },
    }));
    expect((await reviewedLinesNow(root, items)).presence(items[0]!)).toBe("not_looked");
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
