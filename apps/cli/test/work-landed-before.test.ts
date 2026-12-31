import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  assignWork,
  EMPTY_WORK_LEDGER,
  finishWork,
  foldWorkLedger,
  ownerWrote,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { landedBy, landedFollows, onDefaultBranch, type OtherWork } from "../src/work-landed.js";
import { closeLanded } from "../src/work-room-landing.js";

/**
 * pli_a4486fed: Bora approved 1d87d01b8, which main took with #3134. Its worker closed the record on
 * dc9816332, a later merge of main that landed #3129 of another agent, and a look gave Bora a review
 * of "1d87d01b8..1dd921667, which landed past your approval".
 */
const execute = promisify(execFile);
let root = "";
/** Each commit is a minute later than the one before, so Git lists them in one order. */
let minutes = 0;
const git = async (...args: string[]) => {
  const who = ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid"];
  const GIT_COMMITTER_DATE = new Date(Date.UTC(2026, 11, 31, 0, (minutes += 1))).toISOString();
  const env = { ...process.env, GIT_COMMITTER_DATE };
  return (await execute("git", ["-C", root, ...who, ...args], { env })).stdout.trim();
};

/** Commits `file` on `branch`, made from `from` when it is not there yet, and leaves main out. */
async function commitOn(branch: string, file: string, from = "main"): Promise<string> {
  const exists = await git("rev-parse", "-q", "--verify", branch).then(
    () => true,
    () => false,
  );
  await git("checkout", "-q", ...(exists ? [branch] : ["-b", branch, from]));
  await writeFile(resolve(root, file), file);
  await git("add", ".");
  await git("commit", "-q", "-m", file);
  return git("rev-parse", "HEAD");
}

/** Merges `head` into `branch` and returns the merge. */
async function mergeInto(branch: string, head: string): Promise<string> {
  await git("checkout", "-q", branch);
  await git("merge", "-q", "--no-ff", "-m", `Merge ${head}`, head);
  return git("rev-parse", "HEAD");
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-landed-before-")));
  await execute("git", ["init", "-q", "-b", "main", root]);
  await writeFile(resolve(root, "base"), "base");
  await git("add", ".");
  await git("commit", "-q", "-m", "base");
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** Whether an approval of `approved` covers a result that names `merge`, by what records say. */
const covers = async (merge: string, approved: string, otherWork?: OtherWork) =>
  (
    await landedBy(root, [
      { commit: merge, approved: [approved], ...(otherWork === undefined ? {} : { otherWork }) },
    ])
  ).landed
    .get(merge)
    ?.includes(approved) ?? false;

describe("a result that names a later merge of main (pli_a4486fed)", () => {
  it("is covered by the approval main held before, when the merge brought only other work", async () => {
    const approved = await commitOn("own", "own");
    await mergeInto("main", "own");
    const other = await commitOn("other", "other");
    const later = await mergeInto("main", "other");
    expect(await covers(later, approved, (_approved, commits) => commits.includes(other))).toBe(
      true,
    );
    // No record says whose the other head is: its reviewer is called, as before.
    expect(await covers(later, approved, () => false)).toBe(false);
    expect(await covers(later, approved)).toBe(false);
  });

  it("is covered when the approved branch took main on top before it landed", async () => {
    const approved = await commitOn("own", "own");
    await commitOn("first", "first");
    await mergeInto("main", "first");
    await mergeInto("own", "main");
    await mergeInto("main", "own");
    await commitOn("other", "other");
    expect(await covers(await mergeInto("main", "other"), approved, () => true)).toBe(true);
  });

  it("is not covered when the branch went on past the approval and landed too", async () => {
    const approved = await commitOn("own", "own");
    await mergeInto("main", "own");
    await commitOn("own", "past the approval");
    const past = await mergeInto("main", "own");
    expect(await covers(past, approved, () => true)).toBe(false);
    await commitOn("other", "other");
    expect(await covers(await mergeInto("main", "other"), approved, () => true)).toBe(false);
  });

  it("is not covered when the approved branch merged in work main did not hold", async () => {
    const approved = await commitOn("own", "own");
    await commitOn("unseen", "unseen");
    await mergeInto("own", "unseen");
    await mergeInto("main", "own");
    await commitOn("other", "other");
    expect(await covers(await mergeInto("main", "other"), approved, () => true)).toBe(false);
  });

  it("is not covered when another branch went on from the approved commit", async () => {
    const approved = await commitOn("own", "own");
    await commitOn("first", "first");
    await mergeInto("main", "first");
    await commitOn("further", "further", approved);
    await mergeInto("own", "main");
    await mergeInto("main", "own");
    const further = await mergeInto("main", "further");
    expect(await covers(further, approved, () => true)).toBe(false);
  });

  it("is not covered by a merge that a hand changed", async () => {
    const approved = await commitOn("own", "own");
    await mergeInto("main", "own");
    await commitOn("other", "other");
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "--no-commit", "other");
    await writeFile(resolve(root, "by-hand"), "by hand");
    await git("add", ".");
    await git("commit", "-q", "-m", "Merge other, and more");
    const changed = await git("rev-parse", "HEAD");
    expect(await covers(changed, approved, () => true)).toBe(false);
  });

  it("asks of each head that a landing of several joined", async () => {
    const approved = await commitOn("own", "own");
    await mergeInto("main", "own");
    const first = await commitOn("first", "first");
    const second = await commitOn("second", "second");
    await git("checkout", "-q", "-b", "landing", "main");
    await mergeInto("landing", "first");
    await mergeInto("landing", "second");
    const merge = await mergeInto("main", "landing");
    const known =
      (...heads: string[]): OtherWork =>
      (_approved, commits) =>
        heads.some((head) => commits.includes(head));
    expect(await covers(merge, approved, known(first, second))).toBe(true);
    expect(await covers(merge, approved, known(first))).toBe(false);
    expect(await covers(merge, approved, known(second))).toBe(false);
  });
});

describe("a look at such a result (pli_a4486fed)", () => {
  const at = "2026-12-31T10:00:00.000Z";
  const party = (name: string): WorkAgent => ({
    kind: "agent",
    agentId: `agt_${name}`,
    workspaceId: "wsp_room",
  });
  const [yuna, remi, juno, bora] = ["yuna", "remi", "juno", "bora"].map(party) as [
    WorkAgent,
    WorkAgent,
    WorkAgent,
    WorkAgent,
  ];
  const id = (n: number) => `pli_${n.toString(16).padStart(24, "0")}`;
  const [message, work, workReview, other, otherReview] = [1, 2, 3, 4, 5].map(id) as [
    string,
    string,
    string,
    string,
    string,
  ];

  /** Remi's approved work landed, then Juno's; Remi's result names the merge of Juno's. */
  async function look(of: "other work" | "the same work" | "unreviewed work") {
    let ledger: WorkLedger = EMPTY_WORK_LEDGER;
    const apply = (move: WorkMove) => {
      if (!move.ok) throw new Error(move.code);
      ledger = foldWorkLedger(move.events, ledger);
    };
    const assign = (itemId: string, by: WorkAgent, to: WorkAgent, reviews?: string) =>
      apply(
        assignWork(ledger, {
          ...{ itemId, by, to, parentId: message, title: itemId, doneWhen: "done", after: [] },
          ...{ now: at, ...(reviews === undefined ? {} : { reviews }) },
        }),
      );
    const done = (by: WorkAgent, itemId: string, commit: string, verdict: "approve" | null) =>
      apply(
        finishWork(ledger, {
          ...{ itemId, by, turnItemId: itemId, now: at },
          result: { commit, branch: null, verdict, messageDigest: null },
        }),
      );

    const approved = await commitOn("own", "own");
    await mergeInto("main", "own");
    const head = await commitOn("other", "other");
    const later = await mergeInto("main", "other");
    apply(
      ownerWrote(ledger, { agent: yuna, itemId: message, title: "m", startsTurn: true, now: at }),
    );
    assign(work, yuna, remi);
    assign(workReview, yuna, bora, work);
    done(bora, workReview, approved, "approve");
    assign(other, yuna, juno);
    if (of !== "unreviewed work") {
      assign(otherReview, yuna, party("orin"), of === "other work" ? other : work);
      done(party("orin"), otherReview, head, "approve");
    }
    done(remi, work, later, null);
    const before = new Set(ledger.records.keys());
    await closeLanded(
      {
        ledger: () => Promise.resolve(ledger),
        move: (_root, decide) => {
          const move = decide(ledger);
          if (move.ok) ledger = foldWorkLedger(move.events, ledger);
          return Promise.resolve(move);
        },
        onMain: onDefaultBranch,
        landed: landedBy,
        landedFollows,
        now: () => at,
      },
      root,
      ledger,
    );
    return [...ledger.records.values()].filter(({ itemId }) => !before.has(itemId));
  }

  it("calls no reviewer when what the merge brought was approved as other work", async () => {
    expect(await look("other work")).toEqual([]);
  });

  it.each(["the same work", "unreviewed work"] as const)(
    "calls the reviewer as before when the merge brought %s",
    async (of) => {
      const started = await look(of);
      expect(started).toMatchObject([{ reviews: work, worker: bora, state: "open" }]);
      expect(started[0]!.title).toContain("past your approval");
    },
  );
});
