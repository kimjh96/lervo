// ADR-1158: Git that is cut while it moves the base branch leaves files of the new commit under the
// old one. The next cycle ends that move, also when the remote changed the same files again since.
// The cuts are real: a smudge filter ends the Git that writes the file.
import { appendFile, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { alignAndRecordLocalBase } from "../src/local-base-alignment.js";
import { readLocalBaseRecord } from "../src/local-base-record.js";
import {
  commit,
  git,
  lervo,
  removeLocalBaseRepositories,
  repositories,
} from "./local-base-fixture.js";

afterEach(removeLocalBaseRepositories);

const NAMES = ["f0.md", "f1.md", "f2.md", "f3.md", "f4.md"];
const CUT_AT = "f2.md";
const text = (name: string, version: string) => `${name} ${version}\n`.repeat(50);
const now = () => new Date().toISOString();
const later = () => new Date(Date.now() + 11 * 60_000).toISOString();

type Scene = Awaited<ReturnType<typeof repositories>>;

/** The remote gets `version` of every file; `extra` changes more in the same commit. */
async function publish({ other }: Scene, version: string, extra?: () => Promise<unknown>) {
  for (const name of NAMES) await writeFile(join(other, name), text(name, version));
  await extra?.();
  git(other, ["add", "--all"]);
  git(other, ["commit", "--quiet", "--no-verify", "-m", version]);
  git(other, ["push", "--quiet", "origin", "main"]);
  return git(other, ["rev-parse", "HEAD"]);
}

/** A checkout at `one`, with a remote at `two`, which also adds `added.md` and deletes `gone.md`. */
async function behind(): Promise<Scene & { target: string }> {
  const scene = await repositories();
  const { checkout, other } = scene;
  await writeFile(join(checkout, ".git/info/exclude"), ".lervo/\n");
  await publish(scene, "one", () => writeFile(join(other, "gone.md"), "gone\n"));
  git(checkout, ["pull", "--quiet", "--ff-only", "origin", "main"]);
  const target = await publish(scene, "two", async () => {
    await writeFile(join(other, "added.md"), "added\n");
    await rm(join(other, "gone.md"));
  });
  return { ...scene, target };
}

/** Runs one cycle whose Git gets `signal` when it comes to write `path` in the checkout itself. */
async function cutCycle(checkout: string, signal: "TERM" | "KILL", path = CUT_AT) {
  const attributes = join(checkout, ".git/info/attributes");
  const cut = `case "$PWD" in *lervo-base-alignment-*) cat;; *) kill -${signal} $PPID; sleep 1;; esac`;
  git(checkout, ["config", "filter.cut.smudge", cut]);
  await writeFile(attributes, `${path} filter=cut\n`);
  await expect(alignAndRecordLocalBase(checkout, now())).rejects.toThrow();
  await rm(attributes);
  git(checkout, ["config", "--remove-section", "filter.cut"]);
  expect((await readLocalBaseRecord(checkout)).begunMove).toBeDefined();
}

const lockOf = (checkout: string) => join(checkout, ".git/index.lock");
const locked = (checkout: string) =>
  stat(lockOf(checkout)).then(
    () => true,
    () => false,
  );

async function expectFollows({ checkout, head }: Scene, target: string, version: string) {
  expect(head()).toBe(target);
  expect(git(checkout, ["status", "--porcelain"])).toBe("");
  for (const name of NAMES)
    expect(await readFile(join(checkout, name), "utf8")).toBe(text(name, version));
  expect(await readLocalBaseRecord(checkout)).toEqual({});
}

describe("a move of the base branch that was cut (ADR-1158)", () => {
  it.each([
    ["while it writes", CUT_AT],
    ["after the deletions, before it wrote a file", "added.md"],
  ])("ends %s, then follows the remote that moved on", async (_name, path) => {
    const scene = await behind();
    const { checkout, head, target } = scene;
    const from = head();
    await cutCycle(checkout, "TERM", path);
    expect(head()).toBe(from);
    expect(git(checkout, ["status", "--porcelain"])).not.toBe("");
    expect((await readLocalBaseRecord(checkout)).begunMove).toMatchObject({ from, to: target });
    const next = await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it("ends when the remote took back what the cut move wrote", async () => {
    const scene = await behind();
    const { checkout, other } = scene;
    await cutCycle(checkout, "TERM");
    const next = await publish(scene, "one", async () => {
      await writeFile(join(other, "gone.md"), "gone\n");
      await rm(join(other, "added.md"));
    });
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "one");
  });

  it("waits for the lock of a killed Git, then removes it and goes on", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = head();
    await cutCycle(checkout, "KILL");
    expect(await locked(checkout)).toBe(true);
    const next = await publish(scene, "three");
    const waiting = await alignAndRecordLocalBase(checkout, now());
    expect(waiting).toMatchObject({ begunMove: { from } });
    expect(waiting.localBase).toBeUndefined();
    expect([head(), await locked(checkout)]).toEqual([from, true]);
    await alignAndRecordLocalBase(checkout, later());
    await expectFollows(scene, next, "three");
  });

  it("leaves a lock that another program wrote outside the time of the cut", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = head();
    await cutCycle(checkout, "TERM");
    await writeFile(lockOf(checkout), "");
    const written = new Date(Date.now() + 5 * 60_000);
    await utimes(lockOf(checkout), written, written);
    await alignAndRecordLocalBase(checkout, later()).catch(() => undefined);
    expect([head(), await locked(checkout)]).toEqual([from, true]);
  });

  it("ends a move that was cut after the index and before the branch", async () => {
    const scene = await behind();
    const { checkout, head, target } = scene;
    const from = head();
    await cutCycle(checkout, "TERM");
    git(checkout, ["reset", "--quiet", "--hard", target]);
    git(checkout, ["update-ref", "refs/heads/main", from]);
    const next = await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it.each([
    ["empty", 0],
    ["half written", 60],
  ])("writes a file again that is %s", async (_name, bytes) => {
    const scene = await behind();
    const { checkout } = scene;
    await cutCycle(checkout, "TERM");
    await writeFile(join(checkout, CUT_AT), text(CUT_AT, "two").slice(0, bytes));
    const next = await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it("holds on an edit made after the cut, keeps its bytes, and follows once it is gone", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = head();
    await cutCycle(checkout, "TERM");
    await appendFile(join(checkout, "f0.md"), "mine\n");
    const next = await publish(scene, "three");
    for (const at of [now(), later()]) {
      const record = await alignAndRecordLocalBase(checkout, at);
      expect(record).toMatchObject({
        localBase: { reason: "local_changes", head: from },
        begunMove: { from },
      });
    }
    expect(await readFile(join(checkout, "f0.md"), "utf8")).toBe(`${text("f0.md", "two")}mine\n`);
    await writeFile(join(checkout, "f0.md"), text("f0.md", "two"));
    await alignAndRecordLocalBase(checkout, later());
    await expectFollows(scene, next, "three");
  });

  it("keeps an edit that is shorter than what the move writes", async () => {
    const scene = await behind();
    const { checkout } = scene;
    await cutCycle(checkout, "TERM");
    await writeFile(join(checkout, CUT_AT), "mine\n");
    await alignAndRecordLocalBase(checkout, now());
    expect(await readFile(join(checkout, CUT_AT), "utf8")).toBe("mine\n");
  });

  it("removes neither of two files that hold only a beginning", async () => {
    const scene = await behind();
    const { checkout } = scene;
    await cutCycle(checkout, "TERM");
    for (const name of ["f0.md", CUT_AT]) await writeFile(join(checkout, name), `${name} two\n`);
    await publish(scene, "three");
    expect(await alignAndRecordLocalBase(checkout, now())).toMatchObject({
      localBase: { reason: "local_changes" },
    });
    for (const name of ["f0.md", CUT_AT])
      expect(await readFile(join(checkout, name), "utf8")).toBe(`${name} two\n`);
  });

  it("still moves over the same content after a refusal that wrote nothing", async () => {
    const scene = await behind();
    const { checkout } = scene;
    await writeFile(join(checkout, "f0.md"), text("f0.md", "three"));
    expect(await alignAndRecordLocalBase(checkout, now())).toMatchObject({
      localBase: { reason: "local_changes" },
    });
    const next = await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it("reports the undo of a rewrite that was cut", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = await commit(checkout, "lervo.md", "lervo\n", lervo);
    await cutCycle(checkout, "TERM");
    expect((await readLocalBaseRecord(checkout)).begunMove).toMatchObject({ rewritten: true });
    await publish(scene, "three");
    const record = await alignAndRecordLocalBase(checkout, now());
    expect(record).toEqual({
      localBaseMove: expect.objectContaining({ from, to: head(), replayed: 1 }),
    });
    expect(git(checkout, ["status", "--porcelain"])).toBe("");
  });
});
