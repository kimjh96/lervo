// ADR-0704 on real Git repositories, after ADR-0708 retired publication: the resident keeps the
// checkout's base branch at its remote copy, replays Lervo's own commits on top, holds on anything
// of the owner's, and records holds and rewrites in its own private file.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  alignAndRecordLocalBase,
  alignLocalBase,
  nextLocalBaseRecord,
} from "../src/local-base-alignment.js";
import {
  acknowledgeLocalBaseMove,
  LOCAL_BASE_RECORD_PATH,
  readLocalBaseRecord,
} from "../src/local-base-record.js";
import {
  commit,
  git,
  lervo,
  removeLocalBaseRepositories,
  repositories,
} from "./local-base-fixture.js";

afterEach(removeLocalBaseRepositories);

describe("keeping the base branch at its remote copy (ADR-0704, ADR-0708)", () => {
  it("is current at the remote copy, and fast-forwards a base that holds nothing else", async () => {
    const { checkout, advance, head } = await repositories();
    expect(await alignLocalBase(checkout)).toEqual({ status: "current" });
    const before = head();
    const tip = await advance();
    expect(await alignLocalBase(checkout)).toEqual({
      status: "moved",
      from: before,
      to: tip,
      replayed: 0,
      rewritten: false,
    });
    expect(head()).toBe(tip);
  });

  it("replays Lervo's own commits onto the remote copy", async () => {
    const { checkout, advance, head } = await repositories();
    await commit(checkout, "lervo.md", "lervo\n", lervo);
    const before = head();
    const tip = await advance();
    const aligned = await alignLocalBase(checkout);
    expect(aligned).toMatchObject({ status: "moved", from: before, replayed: 1, rewritten: true });
    expect(git(checkout, ["rev-parse", "HEAD^"])).toBe(tip);
    expect(await readFile(join(checkout, "lervo.md"), "utf8")).toBe("lervo\n");
    expect(git(checkout, ["log", "-1", "--format=%ae"])).toBe(lervo.GIT_AUTHOR_EMAIL);
  });

  it("drops a Lervo commit whose change the remote copy already holds", async () => {
    const { checkout, advance } = await repositories();
    await commit(checkout, "lervo.md", "lervo\n", lervo);
    const tip = await advance("lervo.md", "lervo\n");
    expect(await alignLocalBase(checkout)).toMatchObject({ status: "moved", to: tip, replayed: 0 });
  });

  it("holds on the owner's own commit, and leaves the branch where it is", async () => {
    const { checkout, advance, head } = await repositories();
    await commit(checkout, "mine.md", "mine\n");
    await advance();
    const before = head();
    expect(await alignLocalBase(checkout)).toEqual({
      status: "held",
      reason: "other_commits",
      head: before,
    });
    expect(head()).toBe(before);
  });

  it("holds on a Lervo commit that no longer applies on the remote copy", async () => {
    const { checkout, advance, head } = await repositories();
    await commit(checkout, "a.md", "lervo's a\n", lervo);
    await advance("a.md", "the remote's a\n");
    const before = head();
    expect(await alignLocalBase(checkout)).toEqual({
      status: "held",
      reason: "replay_conflict",
      head: before,
    });
    expect(head()).toBe(before);
    expect(git(checkout, ["worktree", "list"]).split("\n")).toHaveLength(1);
  });

  it("holds instead of touching an untracked file the move would overwrite", async () => {
    const { checkout, advance, head } = await repositories();
    await writeFile(join(checkout, "b.md"), "not yet committed\n");
    await advance("b.md", "b\n");
    const before = head();
    expect(await alignLocalBase(checkout)).toEqual({
      status: "held",
      reason: "local_changes",
      head: before,
    });
    expect(await readFile(join(checkout, "b.md"), "utf8")).toBe("not yet committed\n");
  });

  it("does nothing off the base branch or without a remote copy", async () => {
    const { checkout } = await repositories();
    git(checkout, ["checkout", "--quiet", "-b", "feature"]);
    expect(await alignLocalBase(checkout)).toEqual({ status: "not_on_base" });
    git(checkout, ["checkout", "--quiet", "main"]);
    git(checkout, ["update-ref", "-d", "refs/remotes/origin/main"]);
    expect(await alignLocalBase(checkout)).toEqual({ status: "no_remote_base" });
  });

  it("fetches the base branch itself before it aligns, with no FETCH_HEAD", async () => {
    const { checkout, advance, head } = await repositories();
    const tip = await advance("b.md", "b\n", false);
    expect(git(checkout, ["rev-parse", "refs/remotes/origin/main"])).not.toBe(tip);
    const record = await alignAndRecordLocalBase(checkout, "2026-12-04T00:00:00.000Z");
    expect(record.localBase).toBeUndefined();
    expect(head()).toBe(tip);
    await expect(readFile(join(checkout, ".git/FETCH_HEAD"), "utf8")).rejects.toThrow();
  });

  it("records a fetch that fails as a visible hold, and leaves the branch", async () => {
    const { checkout, head } = await repositories();
    git(checkout, ["remote", "set-url", "origin", join(checkout, "..", "missing.git")]);
    const before = head();
    const record = await alignAndRecordLocalBase(checkout, "2026-12-04T00:00:00.000Z");
    expect(record.localBase).toEqual({
      reason: "fetch_failed",
      head: before,
      since: "2026-12-04T00:00:00.000Z",
    });
    expect(await readLocalBaseRecord(checkout)).toEqual(record);
    expect(head()).toBe(before);
  });

  it("records a hold until the base follows, and the last rewrite until acknowledged", async () => {
    const { checkout, advance } = await repositories();
    await commit(checkout, "mine.md", "mine\n");
    await advance();
    const held = await alignAndRecordLocalBase(checkout, "2026-12-04T00:00:00.000Z");
    expect(held.localBase).toMatchObject({ reason: "other_commits" });
    expect(await readLocalBaseRecord(checkout)).toEqual(held);
    // The owner's commit lands on the remote; Lervo's commit on top is then replayed onto it.
    git(checkout, ["pull", "--quiet", "--rebase", "origin", "main"]);
    git(checkout, ["push", "--quiet", "origin", "HEAD:main"]);
    await commit(checkout, "lervo.md", "lervo\n", lervo);
    await advance("c.md", "c\n");
    const moved = await alignAndRecordLocalBase(checkout, "2026-12-04T01:00:00.000Z");
    expect(moved.localBase).toBeUndefined();
    expect(moved.localBaseMove).toMatchObject({ replayed: 1, at: "2026-12-04T01:00:00.000Z" });
    const acknowledged = await acknowledgeLocalBaseMove(checkout);
    expect(acknowledged.acknowledgedMove).toBe(moved.localBaseMove!.to);
    expect(await readLocalBaseRecord(checkout)).toEqual(acknowledged);
    expect(
      JSON.parse(await readFile(join(checkout, LOCAL_BASE_RECORD_PATH), "utf8")),
    ).toMatchObject({ schemaVersion: 1 });
  });

  it("keeps one hold while it lasts, and carries the last rewrite through a fast-forward", () => {
    const head = "a".repeat(40);
    const first = nextLocalBaseRecord(
      {},
      { status: "held", reason: "other_commits", head },
      "2026-12-04T00:00:00.000Z",
    );
    const later = nextLocalBaseRecord(
      first,
      { status: "held", reason: "other_commits", head: "b".repeat(40) },
      "2026-12-04T01:00:00.000Z",
    );
    expect(later.localBase).toEqual(first.localBase);
    const rewrite = nextLocalBaseRecord(
      later,
      { status: "moved", from: head, to: "c".repeat(40), replayed: 2, rewritten: true },
      "2026-12-04T02:00:00.000Z",
    );
    expect(rewrite).toEqual({
      localBaseMove: {
        from: head,
        to: "c".repeat(40),
        replayed: 2,
        at: "2026-12-04T02:00:00.000Z",
      },
    });
    const forward = nextLocalBaseRecord(
      { ...rewrite, acknowledgedMove: "c".repeat(40) },
      { status: "moved", from: "c".repeat(40), to: "d".repeat(40), replayed: 0, rewritten: false },
      "2026-12-04T03:00:00.000Z",
    );
    expect(forward).toEqual({ ...rewrite, acknowledgedMove: "c".repeat(40) });
    expect(nextLocalBaseRecord(forward, null, "2026-12-04T04:00:00.000Z")).toEqual(forward);
  });
});
