import { access, chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { WrittenBreak, WrittenLinePresence } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { turnGit, unlessGitFails } from "../src/terminal-turn-git.js";
import { reviewedLinesNow, toldLinesNow } from "../src/written-branch-lines.js";
import { limitedTo } from "./hook-delivery-fixture.js";
import { git, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function commit(root: string, files: Record<string, string>, ...args: string[]) {
  for (const [path, text] of Object.entries(files)) await write(root, path, text);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "chore: step", ...args);
  return git(root, "rev-parse", "HEAD").trim();
}
/** A checkout on `main` that left `feat`, whose commit `made` wrote `files`. */
async function left(files: Record<string, string>) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-branch-lines-"));
  roots.push(root);
  git(root, "init", "--quiet", "--initial-branch=main");
  await commit(root, { "base.ts": "1\n" });
  git(root, "checkout", "--quiet", "-b", "feat");
  const made = await commit(root, files);
  git(root, "checkout", "--quiet", "main");
  return { root, made };
}
type Answer = NonNullable<WrittenBreak["answer"]>["kind"];
const told = (commitOf: string, over: Partial<WrittenBreak> = {}, answer?: Answer) =>
  ({
    id: JSON.stringify([over, answer]),
    path: "a.ts",
    quote: "wait(500)",
    branch: "feat",
    commit: commitOf,
    ...over,
    ...(answer === undefined ? {} : { answer: { kind: answer, words: "Why.", at: "" } }),
  }) as WrittenBreak;

describe("a told break whose checkout moved to another branch (ADR-1020)", () => {
  it("is looked for on the tip of its own branch, whatever text stands before it there", async () => {
    const { root, made } = await left({
      "a.ts": "  wait(500); // 대표님 — é\n",
      "b.ts": "send(900);\n",
      "gone.ts": "wait(500);\n",
    });
    git(root, "checkout", "--quiet", "feat");
    git(root, "rm", "--quiet", "gone.ts");
    // An amended commit is on no branch any more; the branch still speaks for it.
    await commit(root, { "b.ts": "send(SOON);\n" }, "--amend");
    git(root, "checkout", "--quiet", "main");
    const stands = told(made);
    const corrected = told(made, { path: "b.ts", quote: "send(900)" });
    const removed = told(made, { path: "gone.ts" });
    const unnamable = told(made, { path: "a\nb.ts" });
    const items = [stands, unnamable, corrected, removed];
    const look = await toldLinesNow({ evidenceRoot: root, executionRoot: root }, items);
    expect(items.map(look.presence)).toEqual(["present", "not_looked", "gone", "gone"]);
    expect(look.lines(stands)).toEqual(["wait(500); // 대표님 — é"]);
    expect(look.revisionText(stands)).toBe("  wait(500); // 대표님 — é\n");
    expect([corrected, removed].map(look.revisionText)).toEqual(["send(SOON);\n", null]);
    expect(look.said?.commits).toEqual([made]);
  });

  it("is read from the checkout where that stands on the commit", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    git(root, "merge", "--quiet", "--ff-only", "feat");
    await write(root, "a.ts", "wait(SOON);\n");
    const item = told(made);
    const look = await toldLinesNow({ evidenceRoot: root, executionRoot: root }, [item]);
    expect([look.presence(item), look.revisionText(item)]).toEqual(["gone", null]);
  });

  it("is not looked for when its branch is gone, was never known, or Git does not say", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    const items = [told(made), told(made, { branch: null }), told(made, {}, "corrected")];
    const seen = async () =>
      items.map((await toldLinesNow({ evidenceRoot: root, executionRoot: root }, items)).presence);
    expect(await seen()).toEqual(["present", "not_looked", "present"]);
    git(root, "branch", "--quiet", "-D", "feat");
    expect(await seen()).toEqual(["not_looked", "not_looked", "not_looked"]);
    git(root, "branch", "feat", made);
    await write(root, ".git/config", "[");
    expect(await seen()).toEqual(["not_looked", "not_looked", "not_looked"]);
  });
});

/** Puts a Git before the real one that runs `other` for a command holding `word`. */
async function replaceGit(root: string, word: string, other: (real: string) => string) {
  const bin = resolve(root, ".git/bin");
  await mkdir(bin);
  const path = process.env.PATH ?? "";
  const real = `PATH="${path}" git "$@"`;
  await writeFile(
    resolve(bin, "git"),
    `#!/bin/sh\ncase "$*" in *${word}*) ${other(real)};; *) ${real};; esac\n`,
  );
  await chmod(resolve(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}:${path}`);
}

describe("an answer Git did not give", () => {
  it("is null for a command that failed, was late, or could not start", async () => {
    const { root } = await left({ "a.ts": "1\n" });
    const asked = (deadlineAt?: number) =>
      unlessGitFails(turnGit(root, ["rev-parse", "--verify", "-q", "none"], deadlineAt));
    expect(await asked()).toBeNull();
    expect(await asked(performance.now() - 1)).toBeNull();
    vi.stubEnv("PATH", "");
    expect(await asked()).toBeNull();
  });

  it("does not hide an error that is not Git's", async () => {
    const error = new TypeError("not a function");
    await expect(unlessGitFails(Promise.reject(error))).rejects.toBe(error);
    expect(await unlessGitFails(Promise.resolve("said"))).toBe("said");
  });
});

describe("a line that is not on its branch (ADR-1020)", () => {
  const LINE = { "a.ts": "wait(500);\n" };
  const standing = async (root: string, item: WrittenBreak) =>
    (await toldLinesNow({ evidenceRoot: root, executionRoot: root }, [item])).presence(item);
  /** `feat` after `steps` ran on it, and what a told break of its commit reads then. */
  async function after(
    steps: (root: string, made: string) => unknown,
    files: Record<string, string> = LINE,
    path = "a.ts",
  ) {
    const { root, made } = await left(files);
    git(root, "checkout", "--quiet", "feat");
    await steps(root, made);
    git(root, "checkout", "--quiet", "--force", "main");
    const item = told(made, { path });
    return { root, made, item, presence: await standing(root, item) };
  }
  const fixed = { "a.ts": "wait(SOON);\n" };

  // Each case: what was done, and what the checkout itself reads of the line once it stands there.
  it.each<[string, WrittenLinePresence, (root: string, made: string) => unknown]>([
    ["a later commit", "gone", (root) => commit(root, fixed)],
    ["an amend", "gone", (root) => commit(root, fixed, "--amend")],
    [
      "an amend, then a rebase",
      "gone",
      async (root) => {
        await commit(root, fixed, "--amend");
        git(root, "checkout", "--quiet", "main");
        await commit(root, { "main.ts": "1\n" });
        git(root, "rebase", "--quiet", "main", "feat");
      },
    ],
    [
      "an amend after the branch was moved back onto the commit",
      "gone",
      async (root, made) => {
        git(root, "reset", "--quiet", "--hard", "main");
        git(root, "reset", "--quiet", "--hard", made);
        await commit(root, fixed, "--amend");
      },
    ],
    [
      "a commit on a branch that was moved to another holding the work",
      "gone",
      async (root) => {
        git(root, "branch", "keep");
        git(root, "reset", "--quiet", "--hard", "main");
        git(root, "reset", "--quiet", "--hard", "keep");
        await commit(root, fixed);
      },
    ],
    [
      "a commit that made the file a program",
      "gone",
      async (root) => {
        git(root, "update-index", "--chmod=+x", "a.ts");
        await chmod(resolve(root, "a.ts"), 0o755);
        await commit(root, fixed);
      },
    ],
    [
      "a folder put in the file's place",
      // As it reads anything but a file.
      "unknown",
      async (root) => {
        git(root, "rm", "--quiet", "a.ts");
        await commit(root, { "a.ts/inner.ts": "wait(500);\n" });
      },
    ],
  ])("was corrected by %s", async (_name, inCheckout, steps) => {
    const { root, item, presence } = await after(steps);
    expect(presence).toBe("gone");
    git(root, "checkout", "--quiet", "feat");
    expect(await standing(root, item)).toBe(inCheckout);
  });

  it.each<[string, (root: string, made: string) => unknown]>([
    ["was moved off the commit", (root) => git(root, "reset", "--quiet", "--hard", "main")],
    [
      "was moved off it and went on",
      async (root) => {
        git(root, "reset", "--quiet", "--hard", "main");
        await commit(root, { "other.ts": "1\n" });
      },
    ],
    [
      "was made anew under its name",
      (root) => {
        git(root, "checkout", "--quiet", "main");
        git(root, "branch", "--quiet", "-D", "feat");
        git(root, "branch", "feat");
      },
    ],
    [
      "was moved off it by a write of its ref that left no step",
      async (root) => {
        const main = git(root, "rev-parse", "main");
        await writeFile(resolve(root, ".git/refs/heads/feat"), main);
        git(root, "reset", "--quiet", "--hard");
      },
    ],
    [
      "holds a symbolic link in the file's place",
      async (root) => {
        const target = git(root, "rev-parse", "HEAD:base.ts").trim();
        git(root, "update-index", "--cacheinfo", `120000,${target},a.ts`);
        git(root, "commit", "--quiet", "-m", "chore: link");
      },
    ],
  ])("stays unknown when the branch %s", async (_name, steps) => {
    const { root, item, presence } = await after(steps);
    expect(presence).toBe("not_looked");
    git(root, "checkout", "--quiet", "feat");
    expect(["not_looked", "unknown"]).toContain(await standing(root, item));
  });

  const lose = (root: string, object: string) => {
    const id = git(root, "rev-parse", object).trim();
    return rm(resolve(root, ".git/objects", id.slice(0, 2), id.slice(2)), { force: true });
  };
  it.each([
    ["file", "feat:d/a.ts"],
    ["folder", "feat:d"],
  ])("stays unknown when Git lost the %s", async (_name, object) => {
    const files = { "d/a.ts": "wait(500);\n" };
    const { root, item, presence } = await after(() => undefined, files, "d/a.ts");
    expect(presence).toBe("present");
    await lose(root, object);
    expect(await standing(root, item)).toBe("not_looked");
  });

  it("stays unknown when Git lost its commit, which hides no other line of the branch", async () => {
    let other = "";
    const { root, made, item } = await after(async (at) => {
      await commit(at, fixed, "--amend");
      other = await commit(at, { "b.ts": "send(900);\n" });
      await commit(at, { "b.ts": "send(SOON);\n" });
    });
    await lose(root, made);
    const sent = told(other, { path: "b.ts", quote: "send(900)" });
    expect(
      [item, sent].map(
        (await toldLinesNow({ evidenceRoot: root, executionRoot: root }, [item, sent])).presence,
      ),
    ).toEqual(["not_looked", "gone"]);
  });

  it("stays unknown while Git does not give the branch's steps, and is asked again", async () => {
    const { root, item } = await after((at) => commit(at, fixed, "--amend"));
    await replaceGit(root, "reflog", () => "exit 1");
    expect(await standing(root, item)).toBe("not_looked");
    git(root, "checkout", "--quiet", "feat");
    const look = await toldLinesNow({ evidenceRoot: root, executionRoot: root }, [item]);
    expect([look.presence(item), look.said]).toEqual(["not_looked", null]);
    vi.unstubAllEnvs();
    expect(await standing(root, item)).toBe("gone");
  });

  it.each([
    ["stops inside the file", "head -c 700"],
    ["says nothing", "head -c 0"],
  ])("stays unknown when Git %s and reports success", async (_name, cut) => {
    const long = { "a.ts": `${"z".repeat(3000)}\nwait(500);\n` };
    const { root, item } = await after(() => undefined, long);
    await replaceGit(root, "cat-file", (real) => `${real} | ${cut}`);
    expect(await standing(root, item)).toBe("not_looked");
  });

  it.each([
    ["files", "cat-file"],
    ["folders", "ls-tree"],
    ["the branch's steps", "reflog"],
    ["what the branch holds", "rev-list"],
  ])("stays unknown when Git does not name %s in time", async (_name, word) => {
    const { root, item, presence } = await after(async (at) => {
      await commit(at, fixed);
      git(at, "reflog", "expire", "--expire=now", "refs/heads/feat");
    });
    expect(presence).toBe("gone");
    limitedTo({ writtenBranchGit: 400, writtenHeadGit: 200 });
    const waited = resolve(root, ".git/waited");
    await replaceGit(root, word, (real) => `sleep 2; : > '${waited}'; ${real}`);
    expect(await standing(root, item)).toBe("not_looked");
    await expect(access(waited)).rejects.toThrow("ENOENT");
  });

  it("is not waited for past the time the look has, also where the line still stands", async () => {
    const { root, item, presence } = await after(() => undefined);
    expect(presence).toBe("present");
    limitedTo({ writtenBranchGit: 400, writtenHeadGit: 200 });
    await replaceGit(root, "cat-file", (real) => `sleep 2; ${real}`);
    expect(await standing(root, item)).toBe("not_looked");
  });

  it("is told by the steps of its own branch when another has the same tip", async () => {
    const { root, made, item } = await after((at) => commit(at, fixed, "--amend"));
    git(root, "branch", "other", "feat");
    const items = [item, told(made, { branch: "other" })];
    const seen = async (asked: WrittenBreak[]) =>
      asked.map((await toldLinesNow({ evidenceRoot: root, executionRoot: root }, asked)).presence);
    expect(await seen(items)).toEqual(["gone", "not_looked"]);
    expect(await seen(items.toReversed())).toEqual(["not_looked", "gone"]);
  });

  it("is looked for under a name that Git's path patterns would read as one of theirs", async () => {
    const path = ":(x)a.ts";
    const steps = (root: string) => commit(root, { [path]: "wait(SOON);\n" });
    expect((await after(steps, { [path]: "wait(500);\n" }, path)).presence).toBe("gone");
  });

  it("keeps every commit found outside HEAD for the next look", async () => {
    const { root, made } = await left(LINE);
    git(root, "checkout", "--quiet", "-b", "other");
    const elsewhere = await commit(root, { "b.ts": "send(900);\n" });
    git(root, "checkout", "--quiet", "feat");
    git(root, "reset", "--quiet", "--hard", "main");
    const items = [told(made), told(elsewhere, { branch: "other", path: "b.ts" })];
    const { said } = await toldLinesNow({ evidenceRoot: root, executionRoot: root }, items);
    expect(said?.commits.toSorted()).toEqual([made, elsewhere].toSorted());
  });

  const squash = (root: string) => {
    git(root, "reset", "--quiet", "--soft", "main");
    git(root, "commit", "--quiet", "-m", "chore: one");
  };
  it.each<[string, (root: string) => unknown]>([
    ["was rebuilt after a soft reset", squash],
    [
      "has steps Git does not give in time",
      (root) => {
        // Long enough for the steps that Git does give.
        limitedTo({ writtenBranchGit: 3_000, writtenHeadGit: 3_000 });
        return replaceGit(root, "reflog", (real) => `sleep 6; ${real}`);
      },
    ],
  ])(
    "is not said to stand by the tip of the branch checked out, which %s",
    async (_name, steps) => {
      const { root, made } = await left(LINE);
      git(root, "checkout", "--quiet", "feat");
      await steps(root);
      const item = told(made);
      expect(await standing(root, item)).toBe("present");
      // The files alone lost the line; the tip still holds it.
      await write(root, "a.ts", fixed["a.ts"]);
      expect(await standing(root, item)).toBe("not_looked");
      const answered = told(made, {}, "not_a_break");
      const { presence, revisionText } = await reviewedLinesNow(
        { evidenceRoot: root, executionRoot: root },
        [answered],
      );
      expect([presence(answered), revisionText(answered)]).toEqual(["present", LINE["a.ts"]]);
    },
  );

  // One branch more than are read at once.
  it("is told for each of many branches, by what each did", async () => {
    const { root, made } = await left(LINE);
    const names = Array.from({ length: 5 }, (_, index) => `work-${index}`);
    for (const [index, name] of names.entries()) {
      git(root, "checkout", "--quiet", "-b", name, made);
      if (index % 2 === 0) await commit(root, fixed);
      else git(root, "reset", "--quiet", "--hard", "main");
    }
    git(root, "checkout", "--quiet", "main");
    const items = names.map((branch) => told(made, { branch }));
    const { presence } = await toldLinesNow({ evidenceRoot: root, executionRoot: root }, items);
    expect(items.map(presence)).toEqual(
      names.map((_, index) => (index % 2 === 0 ? "gone" : "not_looked")),
    );
  });
});

describe("an answer under review whose checkout moved (ADR-1020)", () => {
  it("reads the commit itself for text said to break nothing, and only once no branch is left", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    const disputed = told(made, {}, "not_a_break");
    const detached = told(made, { branch: null }, "not_a_break");
    const items = [disputed, detached, told(made, {}, "corrected"), told(made, {}, "changed")];
    const seen = async () =>
      items.map(
        (await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, items)).presence,
      );
    expect(await seen()).toEqual(["present", "present", "present", "present"]);
    git(root, "checkout", "--quiet", "feat");
    await commit(root, { "a.ts": "wait(SOON);\n" });
    git(root, "checkout", "--quiet", "main");
    expect(await seen()).toEqual(["gone", "present", "gone", "gone"]);
    // The commit still holds the words, which says nothing of a correction made elsewhere.
    const unknown = ["present", "present", "not_looked", "not_looked"];
    git(root, "branch", "--quiet", "--force", "feat", "main");
    expect(await seen()).toEqual(unknown);
    git(root, "branch", "--quiet", "-D", "feat");
    expect(await seen()).toEqual(unknown);
  });

  it("does not call words gone that the commit itself never held", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    git(root, "branch", "--quiet", "-D", "feat");
    const item = told(made, { quote: "wait(900)" }, "not_a_break");
    expect(
      (await reviewedLinesNow({ evidenceRoot: root, executionRoot: root }, [item])).presence(item),
    ).toBe("not_looked");
  });
});
