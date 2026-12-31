// ADR-1158: Git that is cut while it moves the base branch leaves files of the new commit under the
// old one. The next cycle ends that move, also when the remote changed the same files again since.
// The cuts are real: a smudge filter ends the Git that writes the file.
import { appendFile, chmod, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { alignAndRecordLocalBase } from "../src/local-base-alignment.js";
import { moveFileMarks } from "../src/local-base-cut-move.js";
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

/** Makes Git run `shell` when it comes to write `path` in the checkout itself. Returns the undo. */
async function breakGit(checkout: string, shell: string, path = CUT_AT) {
  const attributes = join(checkout, ".git/info/attributes");
  const smudge = `if [ . -ef '${checkout}' ]; then ${shell}; else cat; fi`;
  git(checkout, ["config", "filter.cut.smudge", smudge]);
  git(checkout, ["config", "filter.cut.clean", "cat"]);
  git(checkout, ["config", "filter.cut.required", "true"]);
  await writeFile(attributes, `${path} filter=cut\n`);
  return async () => {
    await rm(attributes);
    git(checkout, ["config", "--remove-section", "filter.cut"]);
  };
}

/** Runs one cycle in which Git breaks off at `path` by `shell`. */
async function brokenCycle(checkout: string, shell: string, path?: string) {
  const mend = await breakGit(checkout, shell, path);
  await expect(alignAndRecordLocalBase(checkout, now())).rejects.toThrow();
  await mend();
  expect((await readLocalBaseRecord(checkout)).begunMove).toBeDefined();
}

const cutCycle = (checkout: string, signal: "TERM" | "KILL", path?: string) =>
  brokenCycle(checkout, `kill -${signal} $PPID; sleep 1`, path);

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

  it("ends a move in which Git failed by itself after it wrote files", async () => {
    const scene = await behind();
    const { checkout } = scene;
    await brokenCycle(checkout, "exit 1");
    expect(await readFile(join(checkout, "f0.md"), "utf8")).toBe(text("f0.md", "two"));
    const next = await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it("keeps a file that someone shortened after the time of the cut", async () => {
    const scene = await behind();
    const { checkout } = scene;
    await cutCycle(checkout, "TERM");
    const file = join(checkout, "f0.md");
    await writeFile(file, "f0.md two\n");
    const edited = new Date(Date.now() + 5 * 60_000);
    await utimes(file, edited, edited);
    await publish(scene, "three");
    expect(await alignAndRecordLocalBase(checkout, later())).toMatchObject({
      localBase: { reason: "local_changes" },
      begunMove: { obstacle: "edited" },
    });
    expect(await readFile(file, "utf8")).toBe("f0.md two\n");
  });

  it("notes the time from which Git writes, not the cycle's", async () => {
    const { checkout } = await behind();
    const times = [1, 2].map((minutes) => new Date(Date.now() + minutes * 60_000).toISOString());
    const clock = () => times.shift()!;
    const writes = times[1];
    await breakGit(checkout, "exit 1");
    await expect(alignAndRecordLocalBase(checkout, now(), clock)).rejects.toThrow();
    expect((await readLocalBaseRecord(checkout)).begunMove?.at).toBe(writes);
  });

  it("removes the lock of a Git that was killed before it wrote a file", async () => {
    const scene = await behind();
    const { checkout, target } = scene;
    const mend = await breakGit(checkout, "cat");
    const once = "if mkdir .git/killed; then kill -KILL $PPID; sleep 1; else cat; fi";
    git(checkout, ["config", "filter.cut.clean", once]);
    await utimes(join(checkout, CUT_AT), new Date(), new Date());
    await expect(alignAndRecordLocalBase(checkout, now())).rejects.toThrow();
    await mend();
    expect(await locked(checkout)).toBe(true);
    await alignAndRecordLocalBase(checkout, later());
    await expectFollows(scene, target, "two");
  });

  it("judges the branch as always when the commit it was going to is gone", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = await commit(checkout, "lervo.md", "lervo\n", lervo);
    await cutCycle(checkout, "TERM");
    git(checkout, ["gc", "--quiet", "--prune=now"]);
    await publish(scene, "three");
    expect(await alignAndRecordLocalBase(checkout, now())).toMatchObject({
      localBase: { reason: "local_changes", head: from },
      begunMove: { obstacle: "target_missing" },
    });
    git(checkout, ["reset", "--quiet", "--hard"]);
    git(checkout, ["clean", "--quiet", "--force"]);
    expect(await alignAndRecordLocalBase(checkout, now())).not.toHaveProperty("begunMove");
    expect(head()).not.toBe(from);
  });

  it("holds on a file too large to tell whether Git was cut in it", async () => {
    const scene = await behind();
    const { checkout, other } = scene;
    const large = "x".repeat(17 * 1024 * 1024);
    await publish(scene, "large", () => writeFile(join(other, "large.txt"), large));
    await cutCycle(checkout, "TERM");
    await writeFile(join(checkout, "large.txt"), "x");
    expect(await alignAndRecordLocalBase(checkout, now())).toMatchObject({
      localBase: { reason: "local_changes" },
      begunMove: { obstacle: "file_too_large" },
    });
    expect(await readFile(join(checkout, "large.txt"), "utf8")).toBe("x");
  });
});

describe("a move of the base branch that Git refused (ADR-1158)", () => {
  it.each([
    ["shortened", "f0.md", "f0.md two\n"],
    ["emptied", "f0.md", ""],
    ["began, untracked", "added.md", "add"],
  ])("keeps a file that someone %s, and notes no begun move", async (_name, path, mine) => {
    const scene = await behind();
    const { checkout, head } = scene;
    const from = head();
    await writeFile(join(checkout, path), mine);
    for (const at of [now(), now(), later()])
      expect(await alignAndRecordLocalBase(checkout, at)).toEqual({
        localBase: { reason: "local_changes", head: from, since: expect.any(String) },
      });
    expect(await readLocalBaseRecord(checkout)).not.toHaveProperty("begunMove");
    expect(await readFile(join(checkout, path), "utf8")).toBe(mine);
  });

  it("keeps a file that someone shortens during a merge of their own", async () => {
    const scene = await behind();
    const { checkout, head } = scene;
    git(checkout, ["checkout", "--quiet", "-b", "side"]);
    await commit(checkout, "side.md", "side\n");
    git(checkout, ["checkout", "--quiet", "main"]);
    const from = head();
    git(checkout, ["merge", "--quiet", "--no-ff", "--no-commit", "side"]);
    const held = { localBase: { reason: "local_changes", head: from, since: expect.any(String) } };
    expect(await alignAndRecordLocalBase(checkout, now())).toEqual(held);
    expect(await readLocalBaseRecord(checkout)).toEqual(held);
    await writeFile(join(checkout, "f0.md"), "f0.md two\n");
    expect(await alignAndRecordLocalBase(checkout, now())).toEqual(held);
    git(checkout, ["merge", "--abort"]);
    expect(await alignAndRecordLocalBase(checkout, now())).toEqual(held);
    expect(await readFile(join(checkout, "f0.md"), "utf8")).toBe("f0.md two\n");
  });

  it("does not go to the refused commit once the remote took it back", async () => {
    const scene = await behind();
    const { checkout, other } = scene;
    await writeFile(join(checkout, "f0.md"), "mine\n");
    await alignAndRecordLocalBase(checkout, now());
    git(other, ["reset", "--quiet", "--hard", "HEAD~1"]);
    git(other, ["push", "--quiet", "--force", "origin", "main"]);
    const next = await publish(scene, "three");
    git(checkout, ["checkout", "--quiet", "--", "f0.md"]);
    await alignAndRecordLocalBase(checkout, now());
    await expectFollows(scene, next, "three");
  });

  it("keeps an earlier cut move beside a refusal", async () => {
    const scene = await behind();
    const { checkout, target } = scene;
    await cutCycle(checkout, "TERM");
    const { begunMove } = await readLocalBaseRecord(checkout);
    await appendFile(join(checkout, "f0.md"), "mine\n");
    await publish(scene, "three");
    await alignAndRecordLocalBase(checkout, later());
    expect(begunMove?.to).toBe(target);
    expect((await readLocalBaseRecord(checkout)).begunMove).toEqual({
      ...begunMove,
      obstacle: "edited",
    });
  });
});

describe("the marks that tell a refused move from a failed one (ADR-1158)", () => {
  it("change with a file of the move, also when its bytes stay, and with no other file", async () => {
    const scene = await behind();
    const { checkout, head, target } = scene;
    git(checkout, ["fetch", "--quiet", "origin", "main"]);
    const marks = () => moveFileMarks(checkout, head(), target);
    const before = await marks();
    await writeFile(join(checkout, "a.md"), "not in the move\n");
    expect(await marks()).toBe(before);
    const file = join(checkout, "f0.md");
    await writeFile(file, await readFile(file));
    expect(await marks()).not.toBe(before);
  });

  it.skipIf(process.getuid?.() === 0)("fail on a path that cannot be read", async () => {
    const scene = await behind();
    const { checkout, other, head } = scene;
    const target = await publish(scene, "three", async () => {
      await mkdir(join(other, "closed"));
      await writeFile(join(other, "closed/file.md"), "file\n");
    });
    git(checkout, ["fetch", "--quiet", "origin", "main"]);
    const closed = join(checkout, "closed");
    await mkdir(closed, { mode: 0o000 });
    await expect(moveFileMarks(checkout, head(), target)).rejects.toThrow("EACCES");
    await chmod(closed, 0o700);
  });
});
