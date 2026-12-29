import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { WrittenBreak } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import { reviewedLinesNow, toldLinesNow } from "../src/written-branch-lines.js";
import { git, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
afterEach(async () => {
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
    const look = await toldLinesNow(root, items);
    expect(items.map(look.presence)).toEqual(["present", "not_looked", "gone", "gone"]);
    expect(look.lines(stands)).toEqual(["wait(500); // 대표님 — é"]);
    expect(look.revisionText(stands)).toBe("  wait(500); // 대표님 — é\n");
    expect(look.said?.commits).toEqual([made]);
  });

  it("is read from the checkout where that stands on the commit", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    git(root, "merge", "--quiet", "--ff-only", "feat");
    await write(root, "a.ts", "wait(SOON);\n");
    const item = told(made);
    const look = await toldLinesNow(root, [item]);
    expect([look.presence(item), look.revisionText(item)]).toEqual(["gone", null]);
  });

  it("is not looked for when its branch is gone, was never known, or Git does not say", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    const items = [told(made), told(made, { branch: null }), told(made, {}, "corrected")];
    const seen = async () => items.map((await toldLinesNow(root, items)).presence);
    expect(await seen()).toEqual(["present", "not_looked", "present"]);
    git(root, "branch", "--quiet", "-D", "feat");
    expect(await seen()).toEqual(["not_looked", "not_looked", "not_looked"]);
    git(root, "branch", "feat", made);
    await write(root, ".git/config", "[");
    expect(await seen()).toEqual(["not_looked", "not_looked", "not_looked"]);
  });
});

describe("an answer under review whose checkout moved (ADR-1020)", () => {
  it("reads the commit itself for text said to break nothing, and only once no branch is left", async () => {
    const { root, made } = await left({ "a.ts": "wait(500);\n" });
    const disputed = told(made, {}, "not_a_break");
    const detached = told(made, { branch: null }, "not_a_break");
    const items = [disputed, detached, told(made, {}, "corrected"), told(made, {}, "changed")];
    const seen = async () => items.map((await reviewedLinesNow(root, items)).presence);
    expect(await seen()).toEqual(["present", "present", "present", "present"]);
    git(root, "checkout", "--quiet", "feat");
    await commit(root, { "a.ts": "wait(SOON);\n" });
    git(root, "checkout", "--quiet", "main");
    expect(await seen()).toEqual(["gone", "present", "gone", "gone"]);
    // The commit still holds the words, which says nothing of a correction made elsewhere.
    git(root, "branch", "--quiet", "-D", "feat");
    expect(await seen()).toEqual(["present", "present", "not_looked", "not_looked"]);
  });
});
