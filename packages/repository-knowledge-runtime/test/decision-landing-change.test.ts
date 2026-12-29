import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import {
  checkoutChangedDocuments,
  checkoutRange,
  readDecisionLanding,
  type DecisionNamesFile,
} from "../src/index.js";

const RECORD = "docs/decisions/0001-wait.md";
const TEXT = "# ADR-0001: Wait\n\nStatus: `proposed`\n\n## Decision\n\nA caller waits.\n";
const TIMEOUT_MS = 20_000;

/** A branch that starts at a `main` with one proposed record and one code file. */
async function branch() {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-decision-landing-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const commit = async (files: Record<string, string>) => {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), content);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "chore: step");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await commit({ [RECORD]: TEXT, "src/old.ts": "// ADR-0001\nexport const old = 1;\n" });
  git("switch", "-q", "-c", "work");
  const read = async (names?: DecisionNamesFile) =>
    readDecisionLanding(root, await checkoutRange(root), TIMEOUT_MS, { names: names ?? null });
  return { root, git, commit, read };
}

describe("what a branch adds beyond the default branch (ADR-0995)", () => {
  it("reads the record that an added code line cites, though the branch leaves it as it is", async () => {
    const { commit, read } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001: waits.\nexport const wait = 1;\n" });
    const { change, records } = await read();
    expect([...change.cited]).toEqual([["0001", "src/wait.ts"]]);
    expect(records).toEqual([{ path: RECORD, adr: "0001", content: TEXT }]);
  });

  it("takes no citation from a line the branch did not add, or from a document", async () => {
    const { commit, read } = await branch();
    await commit({
      "src/old.ts": "// ADR-0001\nexport const old = 2;\n",
      "docs/notes.md": "See ADR-0001.\n",
    });
    const { change, records } = await read();
    expect(change.cited.size).toBe(0);
    expect([...change.code]).toEqual(["src/old.ts"]);
    expect(records).toEqual([]);
  });

  it("reads no citation from a deleted file, and no file name from an added line", async () => {
    const { commit, git, read } = await branch();
    git("rm", "-q", "src/old.ts");
    await commit({ "src/a b.ts": "++ b/src/fake.ts\nexport const text = 1; // ADR-0001\n" });
    const { change } = await read();
    expect([...change.paths]).toEqual(["src/a b.ts"]);
    expect([...change.cited]).toEqual([["0001", "src/a b.ts"]]);
  });

  it("leaves out what main gained after the branch started, and what is not committed", async () => {
    const { root, git, commit, read } = await branch();
    git("switch", "-q", "main");
    await commit({ "src/main.ts": "// ADR-0001\n" });
    git("switch", "-q", "work");
    await writeFile(resolve(root, "src/draft.ts"), "// ADR-0001\n");
    expect((await read()).change.paths.size).toBe(0);
  });

  it("reads the branch after it and main merged each other", async () => {
    const { root, git, commit, read } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001\n" });
    git("switch", "-q", "main");
    await commit({ "src/main.ts": "export const main = 1;\n" });
    const [main, work] = [git("rev-parse", "main"), git("rev-parse", "work")];
    git("merge", "-q", "--no-ff", "-m", "chore: merge work", work);
    git("switch", "-q", "work");
    git("merge", "-q", "--no-ff", "-m", "chore: merge main", main);
    await commit({ "src/later.ts": "// ADR-0001\n", "docs/later.md": "Later.\n" });
    expect(git("merge-base", "--all", "main", "HEAD").split("\n")).toHaveLength(2);
    expect([...(await read()).change.paths]).toContain("src/later.ts");
    // The comparison of new decision records starts at the same commit.
    const documents = [{ path: "docs/later.md", blob: git("rev-parse", "HEAD:docs/later.md") }];
    expect(await checkoutChangedDocuments(root, "committed")).toEqual({ documents, earlier: null });
    // Of these, what a commit the checkout stood at had, and what it did not have yet.
    for (const [head, paths] of [
      ["HEAD", ["docs/later.md"]],
      ["HEAD~", []],
    ] as const)
      expect(
        await checkoutChangedDocuments(root, "committed", TIMEOUT_MS, git("rev-parse", head)),
      ).toEqual({ documents, earlier: new Set(paths) });
  });

  it("reads a range noted earlier after the checkout moved to another branch", async () => {
    const { root, git, commit } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001: waits.\n" });
    const noted = await checkoutRange(root);
    // That branch no longer has the record.
    git("switch", "-q", "main");
    git("rm", "-q", RECORD);
    await commit({ "src/other.ts": "export const other = 1;\n" });
    const { change, records } = await readDecisionLanding(root, noted, TIMEOUT_MS);
    expect([...change.cited]).toEqual([["0001", "src/wait.ts"]]);
    expect(records.map(({ path }) => path)).toEqual([RECORD]);
  });

  it("fails when the branch shares no history with the default branch", async () => {
    const { git, commit, read } = await branch();
    git("switch", "-q", "--orphan", "apart");
    await commit({ "src/wait.ts": "// ADR-0001\n" });
    await expect(read()).rejects.toThrow("no merge base");
  });
});

/** Keeps the numbered documents in memory; `held` is what the last check left. */
function namesInMemory(held: string | null = null) {
  const file = {
    held,
    read: () => Promise.resolve(file.held),
    write: (text: string) => {
      file.held = text;
      return Promise.resolve();
    },
  };
  return file;
}

describe("the numbered documents kept between checks (ADR-0995)", () => {
  const MOVED = "docs/later/0001-wait.md";
  const paths = (names: { held: string | null }) =>
    (JSON.parse(names.held!) as { paths: string[] }).paths.sort();

  it("follows records that commits add, move, delete, and bring back", async () => {
    const { git, commit, read } = await branch();
    const names = namesInMemory();
    const steps = [
      () => commit({ "src/wait.ts": "// ADR-0001, ADR-0002\n" }),
      () => commit({ "adr/0002-new name.md": "# ADR-0002: New\n", "adr/notes.md": "Notes.\n" }),
      async () => {
        await mkdir(resolve(git("rev-parse", "--show-toplevel"), "docs/later"));
        git("mv", RECORD, MOVED);
        await commit({ "src/more.ts": "export const more = 1;\n" });
      },
      async () => {
        git("rm", "-q", "adr/0002-new name.md");
        await commit({ "src/less.ts": "export const less = 1;\n" });
      },
      () => Promise.resolve(void git("reset", "-q", "--hard", "HEAD~2")),
    ];
    const seen: string[][] = [];
    for (const step of steps) {
      await step();
      const followed = await read(names);
      const whole = namesInMemory();
      expect(followed).toEqual(await read(whole));
      expect(paths(names)).toEqual(paths(whole));
      seen.push(paths(names));
    }
    expect(seen).toEqual([
      [RECORD],
      ["adr/0002-new name.md", RECORD],
      ["adr/0002-new name.md", MOVED],
      [MOVED],
      ["adr/0002-new name.md", RECORD],
    ]);
  });

  it("reads only what differs from the commit the list is about", async () => {
    const { git, commit, read } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001\n" });
    // A list that lacks the record shows that the whole commit is not listed again.
    const names = namesInMemory(JSON.stringify({ commit: git("rev-parse", "main"), paths: [] }));
    expect((await read(names)).records).toEqual([]);
    expect(JSON.parse(names.held!)).toEqual({ commit: git("rev-parse", "HEAD"), paths: [] });
  });

  it.each([
    ["half a file", '{"commit":"'],
    ["another shape", '{"commit":"--output=x","paths":[]}'],
    ["paths that are no text", '{"commit":"HEAD","paths":[1]}'],
    ["a commit Git no longer has", `{"commit":"${"a".repeat(40)}","paths":[]}`],
  ])("lists the commit again after %s", async (_, held) => {
    const { git, commit, read } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001\n" });
    const names = namesInMemory(held.replace("HEAD", git("rev-parse", "HEAD")));
    expect((await read(names)).records).toEqual([{ path: RECORD, adr: "0001", content: TEXT }]);
    expect(paths(names)).toEqual([RECORD]);
  });

  it("answers the same when the list can be neither read nor kept, and gives the reason", async () => {
    const { commit, read } = await branch();
    await commit({ "src/wait.ts": "// ADR-0001\n" });
    const refused = () => Promise.reject(new Error("EACCES"));
    const kept = await read(namesInMemory());
    expect(kept.namesUnkept).toBeNull();
    expect(await read({ read: refused, write: refused })).toEqual({
      ...kept,
      namesUnkept: "EACCES",
    });
  });
});
