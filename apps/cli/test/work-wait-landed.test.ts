import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { heldWait, ownerWrote, sha256, type WorkAgent } from "@lervo/repository-knowledge";
import { moveWork, readWorkLedger, recordWorkCalled } from "@lervo/repository-knowledge-runtime";
import { describe, expect, it } from "vitest";

import { runWorkCommand } from "../src/work-command.js";
import { onDefaultBranch } from "../src/work-landed.js";
import { endLandedWaits } from "../src/work-room-landing.js";
import {
  caller,
  CONVERSATION,
  io,
  repository,
  sessionOf,
  useSessionFixture,
} from "./agent-session-fixture.js";

useSessionFixture();

const execute = promisify(execFile);
/** The record of the owner's message, which Juno's turn is for. */
const ROOT = `pli_${"1".repeat(24)}`;
const OTHER = `pli_${"2".repeat(24)}`;
const now = () => new Date().toISOString();

/** Juno works on the owner's message in a repository with a commit on `feature` only. */
async function waiting() {
  const { root, juno } = await repository(22);
  const worker: WorkAgent = { kind: "agent", agentId: juno, workspaceId: CONVERSATION };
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
  const providerSessionDigest = sha256(`claude\0${sessionOf(juno)}`);
  await store((storage) =>
    moveWork(
      storage,
      (records) =>
        ownerWrote(records, {
          agent: worker,
          itemId: ROOT,
          title: "The owner's message",
          startsTurn: true,
          now: now(),
        }),
      { now: now(), providerSessionDigest },
    ),
  );
  await store((storage) =>
    recordWorkCalled(storage, readWorkLedger(storage).records.get(ROOT)!, {
      now: now(),
      providerSessionDigest,
    }),
  );
  const onMain = await git("rev-parse", "HEAD");
  await git("checkout", "-q", "-b", "feature");
  await writeFile(resolve(root, "work.txt"), "the result");
  await git("add", ".");
  await git("commit", "-q", "-m", "the result");
  const pending = await git("rev-parse", "HEAD");
  const wait = async (...args: string[]) => {
    const session = io(root);
    const code = await runWorkCommand(
      ["wait", ROOT, "--json", ...args],
      session.value,
      caller(juno),
    );
    return { code, said: session.stdout.join("") + session.stderr.join("") };
  };
  const ledger = () => store((storage) => readWorkLedger(storage));
  const ports = {
    ledger,
    move: (_root: string, decide: Parameters<typeof moveWork>[1]) =>
      store((storage) => moveWork(storage, decide, { now: now() })),
    onMain: onDefaultBranch,
    now,
  };
  const land = async () => {
    await git("checkout", "-q", "main");
    await git("merge", "-q", "--no-ff", "-m", "Merge pull request", "feature");
  };
  return { root, juno, wait, ledger, ports, land, onMain, pending, git };
}

describe("lervo work wait --landed (ADR-0737)", () => {
  it("waits for a commit Git knows and the default branch does not hold yet", async () => {
    const { root, juno, wait, ledger, pending } = await waiting();
    const handed = await wait("--landed", pending.slice(0, 10));
    expect(handed.code, handed.said).toBe(0);
    expect(JSON.parse(handed.said)).toMatchObject({
      wait: { itemId: ROOT, on: "landed", commit: pending, output: null },
    });
    const since = Date.parse((JSON.parse(handed.said) as { wait: { since: string } }).wait.since);
    const held = heldWait(await ledger(), ROOT);
    expect(held).toMatchObject({ on: "landed", commit: pending });
    expect(Date.parse(held!.until) - since).toBe(24 * 3_600_000);
    // The worker's own list says what the record waits for.
    const listed = io(root);
    expect(await runWorkCommand(["list"], listed.value, caller(juno))).toBe(0);
    expect(listed.stdout.join("")).toContain(
      `waits for the default branch to hold ${pending}, until ${held!.until} at the latest`,
    );
  });

  it("refuses a commit Git does not know, and one the default branch holds already", async () => {
    const { wait, ledger, onMain } = await waiting();
    const unknown = await wait("--landed", "0".repeat(40));
    expect(unknown.code).not.toBe(0);
    expect(unknown.said).toContain("work_commit_unknown");
    expect(unknown.said).toContain("git fetch");
    const landed = await wait("--landed", onMain);
    expect(landed.code).not.toBe(0);
    expect(landed.said).toContain("work_commit_landed");
    expect(heldWait(await ledger(), ROOT)).toBeNull();
  });

  // pli_20e2ba47: in ~/Lervo/conclave Git reads HEAD, and both main refs exit 128.
  it("refuses a commit Git reads when no main ref answers, since that wait could never be met", async () => {
    const { wait, ledger, pending, git } = await waiting();
    await git("branch", "-q", "-m", "main", "develop");
    const refused = await wait("--landed", pending);
    expect(refused.code).not.toBe(0);
    expect(refused.said).toContain("work_default_branch_unknown");
    expect(refused.said).toContain("neither refs/heads/main nor refs/remotes/origin/main answered");
    expect(heldWait(await ledger(), ROOT)).toBeNull();
  });

  it("past the deadline, ends lost a wait no main ref answers for any more, though Git reads its commit", async () => {
    const { root, wait, ledger, ports, pending, git } = await waiting();
    expect((await wait("--landed", pending)).code).toBe(0);
    const until = heldWait(await ledger(), ROOT)!.until;
    const past = { ...ports, now: () => new Date(Date.parse(until) + 1).toISOString() };
    await git("branch", "-q", "-m", "main", "develop");
    await endLandedWaits(ports, root, await ledger());
    expect(heldWait(await ledger(), ROOT)).toMatchObject({ on: "landed" });
    const after = await endLandedWaits(past, root, await ledger());
    expect(after.waits.get(ROOT)).toMatchObject({ ended: "lost", commit: pending });
    expect(after.records.get(ROOT)).toMatchObject({ again: false });
  });

  it("goes alone, without a program, a time, or a record", async () => {
    const { wait, ledger, pending } = await waiting();
    for (const extra of [
      ["--until", "2h"],
      ["--run", "--", "true"],
      ["--within", "2h"],
      ["--for", OTHER],
      ["--", "true"],
    ]) {
      const refused = await wait("--landed", pending, ...extra);
      expect(refused.code, extra.join(" ")).not.toBe(0);
      expect(refused.said, extra.join(" ")).toContain("work_usage");
    }
    expect(heldWait(await ledger(), ROOT)).toBeNull();
  });

  it("is met at the first look after the default branch holds the commit", async () => {
    const { root, wait, ledger, ports, land, pending } = await waiting();
    expect((await wait("--landed", pending)).code).toBe(0);
    await endLandedWaits(ports, root, await ledger());
    expect(heldWait(await ledger(), ROOT)).toMatchObject({ on: "landed" });
    await endLandedWaits({ ledger: ports.ledger, move: ports.move, now }, root, await ledger());
    await land();
    expect(heldWait(await ledger(), ROOT)).toMatchObject({ on: "landed" });
    const after = await endLandedWaits(ports, root, await ledger());
    expect(after.waits.get(ROOT)).toMatchObject({ ended: "met", commit: pending });
    expect(heldWait(after, ROOT)).toBeNull();
    expect(after.records.get(ROOT)).toMatchObject({ again: false });
  });

  it("past the deadline, leaves a commit Git reads to time out, and ends one it cannot read lost", async () => {
    const { root, wait, ledger, ports, pending, git } = await waiting();
    expect((await wait("--landed", pending)).code).toBe(0);
    const until = heldWait(await ledger(), ROOT)!.until;
    const past = { ...ports, now: () => new Date(Date.parse(until) + 1).toISOString() };
    // Git reads the commit, and the default branch does not hold it: the deadline's timeout.
    await endLandedWaits(past, root, await ledger());
    expect(heldWait(await ledger(), ROOT)).toMatchObject({ on: "landed", commit: pending });
    // The branch went away unmerged, and Git pruned its commit: Git now fails with exit 128.
    await git("checkout", "-q", "main");
    await git("branch", "-q", "-D", "feature");
    await git("reflog", "expire", "--expire=now", "--all");
    await git("gc", "-q", "--prune=now");
    expect((await onDefaultBranch(root, [pending])).unknown).toEqual(new Set([pending]));
    // Before the deadline it still waits; a fetch may bring the commit.
    await endLandedWaits(ports, root, await ledger());
    expect(heldWait(await ledger(), ROOT)).toMatchObject({ on: "landed" });
    const after = await endLandedWaits(past, root, await ledger());
    expect(after.waits.get(ROOT)).toMatchObject({ ended: "lost", commit: pending });
    expect(heldWait(after, ROOT)).toBeNull();
    expect(after.records.get(ROOT)).toMatchObject({ again: false });
  });
});
