import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  ownerWrote,
  sha256,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { landedBy, landedFollows, onDefaultBranch, resultsAsked } from "../src/work-landed.js";
import { closeLanded } from "../src/work-room-landing.js";
import { landedOf } from "../src/work-room-records.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { withLearned } from "./work-learned-fixture.js";
import { withOrigin } from "./work-origin-fixture.js";

useSessionFixture();

const execute = promisify(execFile);
/** The record of the owner's message, which Juno's turn is for. */
const ROOT = `pli_${"1".repeat(24)}`;
const party = (agentId: string): WorkAgent => ({
  kind: "agent",
  agentId,
  workspaceId: CONVERSATION,
});
const digest = (agentId: string) => sha256(`claude\0${sessionOf(agentId)}`);
const now = () => new Date().toISOString();

/**
 * pli_7b9dc1e7: on 2026-12-08 #1514 landed 13126c77b, which Orin's approval named and which is the
 * child of the result f4b5c5bb0, and a look gave Orin a review of 13126c77b..f4b5c5bb0. Here the
 * owner's message is Juno's work, Orin's review approves `approved`, the child of Juno's `result`.
 */
async function approvedChild(landing: "child" | "result alone" | "after the approved") {
  const { root, juno, orin } = await repository(22);
  const store = async <T>(read: (storage: ProjectStorage) => T): Promise<T> => {
    const storage = await openProjectStorage(root);
    try {
      return read(storage);
    } finally {
      await storage.close();
    }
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
  const commit = async (text: string) => {
    await writeFile(resolve(root, "work.txt"), text);
    await git("commit", "-q", "-am", text);
    return git("rev-parse", "HEAD");
  };
  const run = async (agentId: string, ...args: string[]): Promise<WorkRecord> => {
    const session = io(root);
    const code = await runWorkCommand(
      [...(await withOrigin(withLearned(args), root, caller(agentId))), "--json"],
      session.value,
      caller(agentId),
    );
    expect(code, session.stdout.join("") + session.stderr.join("")).toBe(0);
    return (JSON.parse(session.stdout.join("")) as { record: WorkRecord }).record;
  };
  const ledger = () => store((storage) => readWorkLedger(storage));
  const turn = (agentId: string, record: WorkRecord) =>
    store((storage) =>
      recordWorkCalled(storage, record, { now: now(), providerSessionDigest: digest(agentId) }),
    );
  const land = async () => {
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
    await git("checkout", "-q", "feature");
  };

  await store((storage) =>
    moveWork(
      storage,
      (records) =>
        ownerWrote(records, {
          agent: party(juno),
          itemId: ROOT,
          title: "The owner's message",
          startsTurn: true,
          now: now(),
        }),
      { now: now(), providerSessionDigest: digest(juno) },
    ),
  );
  const work = await run(
    juno,
    ...["assign", "--to", orin, "--title", "Write it", "--done-when", "It is written"],
    ...["--parent", ROOT],
  );
  const review = await run(
    juno,
    ...["assign", "--to", juno, "--title", "Review it", "--done-when", "A verdict"],
    ...["--reviews", work.itemId, "--parent", ROOT],
  );
  await git("checkout", "-q", "-b", "feature");
  await writeFile(resolve(root, "work.txt"), "");
  await git("add", ".");
  const result = await commit("the result");
  if (landing === "result alone") await land();
  const approved = await commit("the result, fixed");
  const past = landing === "after the approved" ? await commit("past the approval") : result;
  await turn(juno, review);
  await run(juno, "done", review.itemId, "--approve", "--commit", approved);
  await turn(orin, work);
  await run(orin, "done", work.itemId, "--commit", past);
  if (landing !== "result alone") await land();
  const look = async (): Promise<WorkLedger> =>
    closeLanded(
      {
        ledger: () => ledger(),
        move: (_root, decide) => store((storage) => moveWork(storage, decide, { now: now() })),
        onMain: onDefaultBranch,
        landed: landedBy,
        landedFollows,
        now,
      },
      root,
      await ledger(),
    );
  const reviewsOf = (records: WorkLedger) =>
    [...records.records.values()].filter(({ reviews }) => reviews === work.itemId);
  /** Juno takes the result it holds, as `lervo work done` with no commit does. */
  const take = async () => {
    const session = io(root);
    const args = ["done", work.itemId, "--json"];
    return { code: await runWorkCommand(args, session.value, caller(juno)), session };
  };
  /** Another work of Orin's under `parentId`, whose result and approval name `named`. */
  const other = async (parentId: string, named: string) => {
    const given = ["--title", `Another at ${named}`, "--done-when", "It is done"];
    const item = await run(juno, "assign", "--to", orin, ...given, "--parent", parentId);
    const read = await run(juno, "assign", "--to", juno, ...given, "--reviews", item.itemId);
    await turn(juno, read);
    await run(juno, "done", read.itemId, "--approve", "--commit", named);
    await turn(orin, item);
    await run(orin, "done", item.itemId, "--commit", named);
    return item;
  };
  /** A work Juno keeps for itself under `parentId`. */
  const own = async (parentId: string) => {
    const given = ["--title", "Above", "--done-when", "It is done"];
    const item = await run(juno, "assign", "--to", juno, ...given, "--parent", parentId);
    await turn(juno, item);
    return item;
  };
  const scene = { look, reviewsOf, take, work, review, juno, result, approved, past };
  return { ...scene, other, own, run, turn, ledger, root, orin };
}

describe("a result whose approved child landed (pli_7b9dc1e7)", () => {
  it("starts no review when main lands the approved child, and the result is taken", async () => {
    const { look, reviewsOf, take, work, review } = await approvedChild("child");
    const after = await look();
    expect(reviewsOf(after).map(({ itemId }) => itemId)).toEqual([review.itemId]);
    const taken = await take();
    expect(taken.code, taken.session.stderr.join("")).toBe(0);
    expect((await look()).records.get(work.itemId)).toMatchObject({ state: "done" });
  });

  it("gives the reviewer a review when the result landed without the approved child", async () => {
    const landed = await approvedChild("result alone");
    const { look, reviewsOf, take, work, review, juno, approved, past } = landed;
    const after = await look();
    const started = reviewsOf(after).filter(({ itemId }) => itemId !== review.itemId);
    // pli_c1c632c0: the approved commit is not in what landed, so the review names no range.
    const title = `Review ${past.slice(0, 9)}, which landed for ${work.itemId} without the commit you approved`;
    expect(started).toMatchObject([{ worker: party(juno), state: "open", title }]);
    expect(started[0]!.doneWhen).toContain(`${approved}, which is not in its history`);
    expect(after.records.get(work.itemId)).toMatchObject({ state: "open" });
    expect((await take()).code).not.toBe(0);
  });

  it("names the range when the landed commit has the approved one in its history", async () => {
    const { look, reviewsOf, work, review, approved, past } =
      await approvedChild("after the approved");
    const started = reviewsOf(await look()).filter(({ itemId }) => itemId !== review.itemId);
    expect(started.map(({ title }) => title)).toEqual([
      `Review ${approved.slice(0, 9)}..${past.slice(0, 9)}, which landed for ${work.itemId} past your approval`,
    ]);
  });
});

// pli_e8dcd090: the contract of ADR-1026, "approved on the record and under it".
describe("what a record's result is asked with (pli_e8dcd090)", () => {
  /** Each asks what the records say of other work (pli_a4486fed). */
  const otherWork: unknown = expect.any(Function);

  it("names the commits approved on it and under it, and none approved for other work", async () => {
    const { work, result, approved, past, juno, other, own, run, ledger } =
      await approvedChild("after the approved");
    const beside = await other(ROOT, past);
    expect(resultsAsked(await ledger(), [ROOT, work.itemId, beside.itemId])).toEqual([
      { commit: past, approved: [approved], otherWork },
      { commit: past, approved: [past], otherWork },
    ]);
    const above = await own(ROOT);
    await other(above.itemId, result);
    await run(juno, "done", above.itemId, "--commit", past);
    expect(resultsAsked(await ledger(), [above.itemId, beside.itemId])).toEqual([
      { commit: past, approved: [result], otherWork },
      { commit: past, approved: [past], otherWork },
    ]);
  });

  it("is what a turn end asks Git, so the approved child counts there too", async () => {
    const { work, result, approved, ledger, root } = await approvedChild("child");
    const ports = { ledger, landed: landedBy };
    const read = await landedOf(ports, root, [ROOT, work.itemId]);
    expect(read.covering).toEqual(new Map([[result, [approved]]]));
  });

  it("covers the commit given to take a result that names none", async () => {
    const { result, approved, juno, orin, run, turn } = await approvedChild("child");
    const given = ["--title", "No commit", "--done-when", "It is done"];
    const item = await run(juno, "assign", "--to", orin, ...given, "--parent", ROOT);
    const read = await run(juno, "assign", "--to", juno, ...given, "--reviews", item.itemId);
    await turn(juno, read);
    await run(juno, "done", read.itemId, "--approve", "--commit", approved);
    await turn(orin, item);
    await run(orin, "done", item.itemId, "--message", "It is written.");
    // Only `approved`, which main holds and which carries `result`, was approved.
    expect(await run(juno, "done", item.itemId, "--commit", result)).toMatchObject({
      state: "done",
    });
  });
});
