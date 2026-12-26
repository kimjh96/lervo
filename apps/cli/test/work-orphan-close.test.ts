// ADR-0771: the owner's delegate closes a result on the commit its review approved once main holds
// it, and hands work whose worker is gone to a live agent, with the real command, store, and Git.
import { execFileSync } from "node:child_process";

import { openProjectStorage } from "@lervo/project-storage";
import {
  assignWork,
  finishWork,
  OWNER,
  ownerWrote,
  retireParty,
  sha256,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runAgentCommand } from "../src/agent-command.js";
import { runWorkCommand } from "../src/work-command.js";
import {
  caller,
  CONVERSATION,
  io,
  launchSession,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";
import { withLearned } from "./work-learned-fixture.js";

useSessionFixture();

const party = (agentId: string) => ({ kind: "agent" as const, agentId, workspaceId: CONVERSATION });
const now = () => new Date().toISOString();
// Each case hires a delegate and runs lervo work on a real store and Git, which takes seconds on a
// busy host, past the unit tests' default.

async function room() {
  const { root, juno, orin } = await repository(22);
  const hire = async (role: string) => {
    const hired = io(root);
    expect(
      await runAgentCommand(["hire", "--role", role, "--write", "--json"], hired.value),
      hired.stderr.join(""),
    ).toBe(0);
    const agentId = (JSON.parse(hired.stdout.join("")) as { agentId: string }).agentId;
    await launchSession(agentId);
    return agentId;
  };
  const yuna = await hire("product-owner");
  // Haru only reviews through the ledger, which never reads the registry, so it is not hired.
  const haru = `agt_${"f".repeat(24)}`;
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", root, "-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args],
      { encoding: "utf8" },
    ).trim();
  const move = async (decide: (ledger: WorkLedger) => WorkMove, by: string) => {
    const storage = await openProjectStorage(root);
    try {
      return moveWork(storage, decide, {
        now: now(),
        providerSessionDigest: sha256(`claude\0${sessionOf(by)}`),
      });
    } finally {
      await storage.close();
    }
  };
  const ledger = async () => {
    const storage = await openProjectStorage(root);
    try {
      return readWorkLedger(storage);
    } finally {
      await storage.close();
    }
  };
  const gone = (agentId: string) =>
    move(
      (current) => retireParty(current, { party: party(agentId), lead: party(agentId) }),
      agentId,
    );
  const run = async (agentId: string, ...args: string[]) => {
    const session = io(root);
    const code = await runWorkCommand(withLearned(args), session.value, caller(agentId));
    return { code, stdout: session.stdout.join(""), stderr: session.stderr.join("") };
  };
  return { juno, orin, yuna, haru, git, move, ledger, gone, run };
}

type Room = Awaited<ReturnType<typeof room>>;

/**
 * pli_86a2d925 as it stood: Orin's work for Juno, whose review by Haru approved a fix on a branch,
 * and whose result names no commit; then Juno and Orin were gone, so the owner holds it.
 */
async function orphanedResult(at: Room) {
  const itemId = `pli_${"c".repeat(24)}`;
  const review = `pli_${"d".repeat(24)}`;
  at.git("checkout", "-q", "-b", "fix");
  at.git("commit", "-q", "--allow-empty", "-m", "fix");
  const fix = at.git("rev-parse", "HEAD");
  at.git("checkout", "-q", "main");
  const assign = (id: string, by: string, to: string, reviews: string | null) =>
    at.move(
      (current) =>
        assignWork(current, {
          itemId: id,
          by: party(by),
          to: party(to),
          parentId: reviews,
          title: reviews === null ? "Parser" : "Review",
          doneWhen: "it is finished",
          after: [],
          reviews,
          now: now(),
        }),
      by,
    );
  const finish = (id: string, by: string, commit: string | null, approve: boolean) =>
    at.move(
      (current) =>
        finishWork(current, {
          itemId: id,
          by: party(by),
          turnItemId: id,
          result: {
            commit,
            branch: null,
            verdict: approve ? "approve" : null,
            messageDigest: null,
          },
          now: now(),
        }),
      by,
    );
  expect((await assign(itemId, at.juno, at.orin, null)).ok).toBe(true);
  expect((await assign(review, at.orin, at.haru, itemId)).ok).toBe(true);
  expect((await finish(review, at.haru, fix, true)).ok).toBe(true);
  expect((await finish(itemId, at.orin, null, false)).ok).toBe(true);
  expect((await at.gone(at.juno)).ok).toBe(true);
  expect((await at.gone(at.orin)).ok).toBe(true);
  const record = (await at.ledger()).records.get(itemId)!;
  expect(record).toMatchObject({ with: OWNER, state: "open", result: { commit: null } });
  return { itemId, fix };
}

const code = (answer: { stdout: string }) =>
  (JSON.parse(answer.stdout) as { error: { code: string } }).error.code;

describe("lervo work done on an orphaned result (ADR-0771)", () => {
  it("takes it for the owner on the approved commit only once main holds it", async () => {
    const at = await room();
    const { itemId, fix } = await orphanedResult(at);
    expect(code(await at.run(at.yuna, "done", itemId, "--json"))).toBe("work_not_approved");
    const early = await at.run(at.yuna, "done", itemId, "--commit", fix, "--learned", "none");
    expect(early.code).toBe(1);
    expect(early.stderr).toContain("only once the project's main branch holds that commit");
    expect((await at.ledger()).records.get(itemId)?.state).toBe("open");

    at.git("merge", "-q", "--ff-only", "fix");
    const taken = await at.run(at.yuna, "done", itemId, "--commit", fix, "--learned", "none");
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    expect(taken.stdout).toContain(`Accepted the result of ${itemId} "Parser" for the owner.`);
    const record = (await at.ledger()).records.get(itemId)!;
    expect(record).toMatchObject({ state: "done", result: { commit: fix, branch: "main" } });
  }, 30_000);

  it("refuses a commit no review approved, even on main", async () => {
    const at = await room();
    const { itemId } = await orphanedResult(at);
    const head = at.git("rev-parse", "main");
    const answer = await at.run(
      at.yuna,
      ...["done", itemId, "--commit", head, "--learned", "none", "--json"],
    );
    expect(code(answer)).toBe("work_not_approved");
  }, 30_000);

  it("refuses with work_main_unknown, changing nothing, when Git names no main branch", async () => {
    const at = await room();
    const { itemId, fix } = await orphanedResult(at);
    at.git("merge", "-q", "--ff-only", "fix");
    // No remote advertises a default and neither main nor master exists, so Lervo cannot look.
    at.git("branch", "-m", "main", "trunk");
    const before = await at.ledger();
    const answer = await at.run(
      at.yuna,
      ...["done", itemId, "--commit", fix, "--learned", "none", "--json"],
    );
    expect(answer.code).toBe(1);
    expect(code(answer)).toBe("work_main_unknown");
    const after = await at.ledger();
    expect(after.records.get(itemId)).toEqual(before.records.get(itemId));
    expect([...after.records.values()]).toEqual([...before.records.values()]);
  }, 30_000);
});

describe("lervo work done on an orphaned result through a merge (ADR-0771)", () => {
  it("takes it on a merge that lands the approved commit", async () => {
    const at = await room();
    const { itemId } = await orphanedResult(at);
    at.git("merge", "-q", "--no-ff", "-m", "merge fix", "fix");
    const merge = at.git("rev-parse", "HEAD");
    const taken = await at.run(at.yuna, "done", itemId, "--commit", merge, "--learned", "none");
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    expect((await at.ledger()).records.get(itemId)?.result?.commit).toBe(merge);
  }, 30_000);

  it("names the merge Git cannot merge again, so the refusal says why", async () => {
    const at = await room();
    const { itemId } = await orphanedResult(at);
    at.git("checkout", "-q", "-b", "other", "main");
    at.git("commit", "-q", "--allow-empty", "-m", "other");
    at.git("checkout", "-q", "main");
    at.git("merge", "-q", "--no-ff", "-m", "merge both", "fix", "other");
    const merge = at.git("rev-parse", "HEAD");
    const answer = await at.run(
      at.yuna,
      ...["done", itemId, "--commit", merge, "--learned", "none", "--json"],
    );
    expect(code(answer)).toBe("work_not_approved");
    const { merges } = (JSON.parse(answer.stdout) as { error: { merges?: unknown[] } }).error;
    expect(merges).toEqual([{ merge, code: "merge_octopus" }]);
  }, 30_000);
});

describe("lervo work assign on orphaned work (ADR-0771)", () => {
  it("hands it to a live agent for the owner, where sending it back is refused", async () => {
    const at = await room();
    const itemId = `pli_${"e".repeat(24)}`;
    const wrote = await at.move(
      (current) =>
        ownerWrote(current, {
          agent: party(at.juno),
          itemId,
          title: "Owner message",
          startsTurn: true,
          now: now(),
        }),
      at.juno,
    );
    expect(wrote.ok).toBe(true);
    expect((await at.gone(at.juno)).ok).toBe(true);
    expect((await at.ledger()).records.get(itemId)?.with).toEqual(OWNER);

    expect(code(await at.run(at.yuna, "return", itemId, "--json"))).toBe("work_worker_gone");
    const other = await at.run(at.orin, "assign", itemId, "--to", at.yuna, "--json");
    expect(code(other)).toBe("work_not_yours");
    const handed = await at.run(at.yuna, "assign", itemId, "--to", at.orin, "--json");
    expect(handed.code, handed.stdout).toBe(0);
    expect(JSON.parse(handed.stdout)).toMatchObject({ changed: true, forOwner: true });
    const record = (await at.ledger()).records.get(itemId)!;
    expect(record).toMatchObject({ with: party(at.orin), worker: party(at.orin) });
  }, 30_000);
});

describe("lervo work done on a review that closed with the reviewer's problem (ADR-0771)", () => {
  it("lets the reviewer approve a commit main holds, so the held result closes", async () => {
    const at = await room();
    const itemId = `pli_${"a".repeat(24)}`;
    const review = `pli_${"b".repeat(24)}`;
    const before = at.git("rev-parse", "main");
    at.git("checkout", "-q", "-b", "fix");
    at.git("commit", "-q", "--allow-empty", "-m", "fix");
    const fix = at.git("rev-parse", "HEAD");
    at.git("checkout", "-q", "main");
    const assign = (id: string, by: string, to: string, reviews: string | null) =>
      at.move(
        (current) =>
          assignWork(current, {
            itemId: id,
            by: party(by),
            to: party(to),
            parentId: reviews,
            title: reviews === null ? "Parser" : "Review",
            doneWhen: "it is finished",
            after: [],
            reviews,
            now: now(),
          }),
        by,
      );
    const finish = (id: string, by: string, commit: string | null, verdict: "problem" | null) =>
      at.move(
        (current) =>
          finishWork(current, {
            itemId: id,
            by: party(by),
            turnItemId: id,
            result: { commit, branch: null, verdict, messageDigest: null },
            now: now(),
          }),
        by,
      );
    // pli_800a1a52 as it stood: Orin's problem closed with its review, then the fix was given.
    expect((await assign(itemId, at.juno, at.haru, null)).ok).toBe(true);
    expect((await assign(review, at.haru, at.orin, itemId)).ok).toBe(true);
    expect((await finish(review, at.orin, before, "problem")).ok).toBe(true);
    expect((await finish(review, at.haru, null, null)).ok).toBe(true);
    expect((await finish(itemId, at.haru, fix, null)).ok).toBe(true);
    expect((await at.ledger()).records.get(review)?.state).toBe("done");
    expect(code(await at.run(at.juno, "done", itemId, "--json"))).toBe("work_not_approved");

    const approve = ["done", review, "--approve", "--commit", fix, "--learned", "none", "--json"];
    const closed = (await at.ledger()).records.get(review)!;
    expect(code(await at.run(at.orin, ...approve))).toBe("work_lift_off_main");
    // Refused off main, the closed review keeps its verdicts and state as they were.
    const kept = (await at.ledger()).records.get(review)!;
    expect(kept).toEqual(closed);
    expect(kept.verdicts.map(({ verdict }) => verdict)).toEqual(["problem"]);
    at.git("merge", "-q", "--ff-only", "fix");
    const lifted = await at.run(at.orin, ...approve);
    expect(lifted.code, lifted.stdout).toBe(0);
    expect((await at.ledger()).records.get(review)).toMatchObject({ state: "done" });
    const taken = await at.run(at.juno, "done", itemId, "--learned", "none");
    expect(taken).toMatchObject({ code: 0, stderr: "" });
    expect((await at.ledger()).records.get(itemId)?.state).toBe("done");
  }, 30_000);
});
