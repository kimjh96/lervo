import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as pathChanges from "../src/document-freshness-path-changes.js";
import type { QueuedDocumentFreshnessSuspicion } from "../src/document-freshness-suspicion-queue.js";
import {
  measureProcessCost,
  observeDocumentFreshnessFindings,
  withRepositoryScansAbandonedBy,
} from "../src/index.js";
import { KeptGitAnswers, type AskGit } from "../src/kept-git-answers.js";
import * as lintQuery from "../src/lint-query.js";
import { preparationCachePath } from "../src/preparation-cache-file.js";

// ADR-1206: a document check asks Git only what no earlier one was answered.

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const NAMES = ["a", "b", "c", "d"];
const DOCUMENTS = NAMES.map((name) => `docs/${name}.md`);
const gone = (name: string) => `src/${name}/gone.ts`;

/** Documents that each link to a file of their own, which a commit deleted. */
async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-kept-questions-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  const write = async (path: string, content: string) => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Someone");
  git("config", "user.email", "someone@example.com");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_keptquestions" }));
  for (const name of NAMES) {
    await write(gone(name), `export const ${name} = "${name.repeat(40)}";\n`);
    await write(`docs/${name}.md`, `# ${name}\n\nSee [it](../${gone(name)}).\n`);
  }
  commit("start");
  git("rm", "-rq", ...NAMES.map(gone));
  commit("remove");
  return { root, git, write, commit };
}

const AT = new Date("2027-01-01T00:00:00Z");

/** One check, with the Git commands its questions ran. */
async function check(root: string, questionMilliseconds?: number, clock = () => AT) {
  const { value, cost } = await measureProcessCost(() =>
    observeDocumentFreshnessFindings({
      ...{ repositoryRoot: root, now: AT, clock },
      ...(questionMilliseconds === undefined ? {} : { questionMilliseconds }),
    }),
  );
  return { findings: value.findings, git: cost.scopes.questions?.gitProcesses ?? {}, cost };
}

/** What a check finds that was told nothing by an earlier one. */
async function fresh(root: string) {
  const { ".": unused, ...cache } = { ".": null, path: preparationCachePath("question-answers") };
  void unused;
  await rm(resolve(root, cache.path), { recursive: true, force: true });
  return check(root);
}

const movedTo = (findings: Awaited<ReturnType<typeof check>>["findings"]) =>
  Object.fromEntries(
    findings.map((finding) => [
      finding.documentPath,
      finding.connectedPathChanges.map(({ renamedTo }) => renamedTo),
    ]),
  );

/** Ends the turn of a check when its questions have come to the document `count` of them. */
async function cutAtQuestion(root: string, count: number) {
  const turn = new AbortController();
  const read = pathChanges.connectedPathChanges;
  let begun = 0;
  const spy = vi.spyOn(pathChanges, "connectedPathChanges").mockImplementation((input) => {
    begun += 1;
    if (begun === count) turn.abort();
    return read(input);
  });
  try {
    return await withRepositoryScansAbandonedBy(turn.signal, () => check(root, 0)).then(
      () => "whole",
      (error: Error) => error.name,
    );
  } finally {
    spy.mockRestore();
  }
}

describe("what a document check asks Git", () => {
  it("is not asked again while nothing changed", async () => {
    const { root } = await repository();
    const first = await check(root);
    expect(first.findings.map(({ documentPath }) => documentPath)).toEqual(DOCUMENTS);
    expect(first.git).toMatchObject({ log: 4, diff: 4 });
    expect(first.cost.scopes.tool_ownership?.gitProcesses).toMatchObject({ log: 1 });
    const again = await check(root);
    expect(again.git).toEqual({});
    expect(again.cost.scopes.tool_ownership?.gitProcesses).not.toHaveProperty("log");
    expect(again.findings).toEqual(first.findings);
  });

  it("is asked again only of what a commit touched, and answers as a fresh check", async () => {
    const { root, git, write, commit } = await repository();
    await check(root);
    await write(gone("b"), `export const b = "${"b".repeat(40)}";\n`);
    commit("bring back");
    git("mv", gone("b"), "src/moved.ts");
    commit("move");
    const after = await check(root);
    expect(after.git).toMatchObject({ log: 1, diff: 1 });
    expect(movedTo(after.findings)).toEqual({
      "docs/a.md": [null],
      "docs/b.md": ["src/moved.ts"],
      "docs/c.md": [null],
      "docs/d.md": [null],
    });
    expect(after.findings).toEqual((await fresh(root)).findings);
  });

  it("stands when the tip commit is replaced on a later base", async () => {
    const { root, git, write, commit } = await repository();
    const base = git("rev-parse", "HEAD");
    await write("src/assembled.ts", "export const one = 1;\n");
    commit("assembled");
    await check(root);
    git("reset", "-q", "--hard", base);
    await write("src/other.ts", "export const other = 1;\n");
    commit("the base moved");
    await write("src/assembled.ts", "export const two = 2;\n");
    commit("assembled again");
    const after = await check(root);
    expect(after.git).toEqual({});
    expect(after.findings).toEqual((await fresh(root)).findings);
  });
});

describe("a document check whose turn ends while it asks", () => {
  it("leaves its answers to the next check, which finds what a whole one finds", async () => {
    const { root } = await repository();
    expect(await cutAtQuestion(root, 3)).toBe("AbortError");
    const next = await check(root);
    expect(next.git).toMatchObject({ log: 1, diff: 1 });
    expect(next.findings).toEqual((await fresh(root)).findings);
  });

  it("comes to its end though every turn is over at the first question and commits come between", async () => {
    const { root, write, commit } = await repository();
    const turns: string[] = [];
    while (turns.at(-1) !== "whole" && turns.length < 10) {
      await write(gone("a"), `export const turn = ${turns.length};\n`);
      commit("bring back");
      await rm(resolve(root, gone("a")));
      commit("remove again");
      turns.push(await cutAtQuestion(root, 1));
    }
    expect(turns).toEqual(["AbortError", "AbortError", "AbortError", "whole"]);
  });

  it.each([
    ["asks on for the minute its questions have", 59, "whole"],
    ["ends once its questions had their minute", 60, "AbortError"],
  ])("%s", async (_name, seconds, end) => {
    const { root } = await repository();
    let asked = 0;
    const clock = () => new Date(AT.getTime() + (asked++ === 0 ? 0 : seconds * 1_000));
    const turn = new AbortController();
    const lint = lintQuery.lintRepositoryKnowledge;
    vi.spyOn(lintQuery, "lintRepositoryKnowledge").mockImplementation(async (...input) => {
      const result = await lint(...input);
      turn.abort();
      return result;
    });
    const checked = withRepositoryScansAbandonedBy(turn.signal, () =>
      check(root, undefined, clock),
    );
    if (end !== "whole") return expect(checked).rejects.toMatchObject({ name: end });
    const { findings, cost } = await checked;
    expect(findings).toHaveLength(NAMES.length);
    // The lifecycle record is no part of the observation, so a turn that is over leaves it.
    expect(cost.scopes).not.toHaveProperty("lifecycle");
  });
});

describe("kept answers of Git", () => {
  const changed =
    (...paths: string[]) =>
    async () => ({ paths: new Set(paths), shared: "one" });
  const question = (name: string, ...paths: string[]) => ({ asks: [name], paths });
  /** What a check at commit "one" kept, as a check at "two" takes it after `paths` changed. */
  async function keptAfter(paths: string[], whole = true) {
    const first = await KeptGitAnswers.at("one", null, changed());
    await first.ask(question("folder", "src/folder/"), async () => "folder");
    await first.ask(question("file", "src/file.ts"), async () => null);
    return KeptGitAnswers.at("two", first.snapshot(whole), changed(...paths));
  }
  async function asked(kept: KeptGitAnswers) {
    const again: string[] = [];
    for (const [name, path] of [
      ["folder", "src/folder/"],
      ["file", "src/file.ts"],
    ] as const)
      await kept.ask(question(name, path), async () => again.push(name));
    return again;
  }

  it.each([
    [["docs/a.md"], []],
    [["src/folder/deep/one.ts"], ["folder"]],
    [["src/file.ts"], ["file"]],
    [["docs/.gitattributes"], ["folder", "file"]],
  ])("are asked for again after a commit changed %j: %j", async (paths, again) => {
    expect(await asked(await keptAfter(paths))).toEqual(again);
  });

  it.each([
    [["src/file.ts", "docs/a.md"], "src/file.ts", true],
    [["."], "docs/a.md", true],
    [["."], null, false],
  ])(
    "of a question on %j are asked for again after a change of %s: %s",
    async (on, path, again) => {
      const first = await KeptGitAnswers.at("one", null, changed());
      await first.ask(question("one", ...on), async () => "kept");
      const since = changed(...(path === null ? [] : [path]));
      const later = await KeptGitAnswers.at("two", first.snapshot(true), since);
      expect(later.find(question("one", ...on)) === null).toBe(again);
    },
  );

  it("are all asked for again where the commits since are unknown", async () => {
    const first = await keptAfter([]);
    await asked(first);
    const later = await KeptGitAnswers.at("three", first.snapshot(true), async () => null);
    expect(await asked(later)).toEqual(["folder", "file"]);
  });

  it("do not hold a failed reading", async () => {
    const kept = await KeptGitAnswers.at("one", null, changed());
    const failing = kept.ask(question("file"), () => Promise.reject(new Error("no Git")));
    await expect(failing).rejects.toThrow("no Git");
    expect(await kept.ask(question("file"), async () => "read")).toBe("read");
  });

  it("drop what a whole check no longer asked, and not what a cut one had not come to", async () => {
    for (const [whole, again] of [
      [true, ["file"]],
      [false, []],
    ] as const) {
      const second = await keptAfter([]);
      await second.ask(question("folder", "src/folder/"), async () => "unused");
      const third = await KeptGitAnswers.at("three", second.snapshot(whole), changed());
      expect(await asked(third)).toEqual(again);
    }
  });

  it("have nothing to store when a check at the same commit asked the same", async () => {
    const second = await keptAfter([]);
    await asked(second);
    const third = await KeptGitAnswers.at("two", second.snapshot(true), changed());
    await asked(third);
    expect(third.snapshot(true)).toBeNull();
  });
});

describe("the changes a question names", () => {
  /** Reads the changes of one queued change, and returns the questions that may be kept. */
  async function keptQuestions(commits: (head: string) => string[], missing: string[] = []) {
    const { root, git } = await repository();
    const head = git("rev-parse", "HEAD");
    const queued = {
      ...{ suspicionSetId: "kfsus_1", occurredAt: AT.toISOString() },
      ...{ baseRevision: git("rev-parse", "HEAD~1"), headRevision: head },
      document: {
        ...{ documentPath: "docs/a.md", summary: false },
        reasons: [{ reason: "path_changed", target: "path:docs/a.md", line: 1, via: null }],
        settlement: { settlement: "queued", documentHash: null, occurredAt: AT.toISOString() },
      },
    } as QueuedDocumentFreshnessSuspicion;
    const kept: unknown[] = [];
    const ask: AskGit = (question, read) => {
      kept.push(question.asks[0]);
      return read();
    };
    const revisions = { commits: new Set(commits(head)) };
    const missingTargets = missing;
    await pathChanges.connectedPathChanges({ root, head, ask, revisions, queued, missingTargets });
    return kept;
  }

  it("are kept only while both commits of the change are there", async () => {
    expect(await keptQuestions(() => [])).toEqual([]);
    expect(await keptQuestions((head) => [head])).toEqual([]);
  });

  it("are read again after a commit touched a path whose state now is asked", async () => {
    const { root, git, write, commit } = await repository();
    const named = {
      ...{ suspicionSetId: "kfsus_2", occurredAt: AT.toISOString() },
      ...{ baseRevision: null, headRevision: null },
      document: {
        ...{ documentPath: "docs/a.md", summary: false },
        reasons: [{ reason: "symbol_removed", target: "path:docs/b.md", line: 1, via: null }],
        settlement: { settlement: "queued", documentHash: null, occurredAt: AT.toISOString() },
      },
    } as unknown as QueuedDocumentFreshnessSuspicion;
    const revisions = { commits: new Set<string>() };
    const read = (head: string, ask: AskGit) =>
      pathChanges.suspicionNamedObjects({ root, head, ask, revisions, queued: named });
    const first = git("rev-parse", "HEAD");
    const answers = await KeptGitAnswers.at(first, null, async () => null);
    const before = await read(first, answers.ask);
    await write("docs/b.md", "# Another\n");
    commit("edit");
    const head = git("rev-parse", "HEAD");
    const later = await KeptGitAnswers.at(head, answers.snapshot(true), async () => ({
      ...{ paths: new Set(["docs/b.md"]), shared: first },
    }));
    const after = await read(head, later.ask);
    expect(before[0]?.objectHash).toMatch(/./u);
    expect(after[0]?.objectHash).toMatch(/./u);
    expect(after).not.toEqual(before);
  });

  it("are not kept for a target that Git takes for a pattern", async () => {
    expect(await keptQuestions(() => [], ["src/*/gone.ts", "src/a/gone.ts"])).toEqual([
      "rename_target",
    ]);
  });
});
