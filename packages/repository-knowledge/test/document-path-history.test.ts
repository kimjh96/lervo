// ADR-1152: which paths history ever held is read once, kept, and undecided until it is read.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import { referenceTargetHistory } from "../src/document-freshness-reference-history.js";
import { observeDocumentFreshnessFindings } from "../src/index.js";

const shallow = vi.hoisted(() => ({ askedBeforeTheCut: 0 }));
vi.mock("../src/document-code-name-history.js", async (original) => {
  const real = await original<typeof import("../src/document-code-name-history.js")>();
  return {
    ...real,
    shallowRepository: async (root: string) =>
      shallow.askedBeforeTheCut-- > 0 ? false : real.shallowRepository(root),
  };
});

const KEPT = ".lervo/state/knowledge/freshness-suspicions/path-history.json";
const NEVER = "fixtures/never.json";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A repository whose main line holds `commits` commits, the n-th of which adds `n/file.ts`. */
async function repository(commits: number) {
  const root = await mkdtemp(join(tmpdir(), "lervo-path-history-"));
  roots.push(root);
  const git = (args: string[], input?: string) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", input }).trim();
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Someone"]);
  git(["config", "user.email", "someone@example.com"]);
  const stream = Array.from({ length: commits }, (_, index) => {
    const who = `committer Someone <someone@example.com> ${1_700_000_000 + index} +0000`;
    const gone = index === 0 ? "" : `D ${index - 1}/file.ts\n`;
    return `commit refs/heads/main\n${who}\ndata 1\nc\n${gone}M 100644 inline ${index}/file.ts\ndata 1\nx\n`;
  });
  git(["fast-import", "--quiet"], `${stream.join("\n")}\n`);
  git(["reset", "-q", "--hard"]);
  const head = () => git(["rev-parse", "HEAD"]);
  const commit = async (path: string, text = "x\n") => {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), text);
    git(["add", "--", path]);
    git(["commit", "-q", "-m", "change"]);
    return head();
  };
  const ask = async (
    targets: string[],
    more: Partial<Parameters<typeof referenceTargetHistory>[0]> = {},
  ) => {
    const answer = await referenceTargetHistory({
      ...{ root, head: head(), assembledCommit: null, targets },
      ...more,
    });
    return {
      never: [...answer.neverTracked].sort(),
      undecided: [...answer.undecided].sort(),
      health: answer.health,
    };
  };
  const kept = async () => {
    const state = JSON.parse(await readFile(resolve(root, KEPT), "utf8")) as {
      commit: string;
      paths: string[];
    };
    return { ...state, paths: state.paths.sort() };
  };
  const keep = async (value: unknown) => writeFile(resolve(root, KEPT), JSON.stringify(value));
  return { root, git, head, commit, ask, kept, keep };
}

const read = { status: "read", waitingDocuments: 0 };

describe("reading which paths history held", () => {
  it("goes on from what it kept, and reads only the commits after it", async () => {
    const r = await repository(3);
    expect(await r.ask(["0/file.ts", NEVER])).toEqual({
      ...{ never: [NEVER], undecided: [], health: read },
    });
    const first = await r.kept();
    expect(first).toMatchObject({
      commit: r.head(),
      paths: ["0/file.ts", "1/file.ts", "2/file.ts"],
    });

    // Only a reading that begins at the kept commit still knows a path that no commit holds.
    await r.keep({ ...first, paths: [...first.paths, "kept/only.ts"] });
    const next = await r.commit("new.ts");
    expect((await r.ask(["0/file.ts", "kept/only.ts", "new.ts", NEVER])).never).toEqual([NEVER]);
    expect((await r.kept()).commit).toBe(next);
  });

  it("goes on in the next observation when its time ends, and keeps what it read", async () => {
    const r = await repository(450);
    // Every look at the clock is one second after the last.
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 1_000));
    const targets = ["10/file.ts", "300/file.ts", NEVER];
    const reading = { status: "reading", waitingDocuments: 0 };
    expect(await r.ask(targets, { readMilliseconds: 0 })).toEqual({
      ...{ never: [], undecided: [...targets], health: reading },
    });
    expect(await r.ask(targets, { readMilliseconds: 1_500 })).toEqual({
      ...{ never: [], undecided: ["300/file.ts", NEVER], health: reading },
    });
    expect((await r.kept()).paths).toHaveLength(200);
    expect(await r.ask(targets, { readMilliseconds: 10_000 })).toEqual({
      ...{ never: [NEVER], undecided: [], health: read },
    });
    expect((await r.kept()).paths).toHaveLength(450);
  });

  it("holds a path that only a merged branch had, also when it is merged later", async () => {
    const r = await repository(2);
    r.git(["checkout", "-q", "-b", "side"]);
    await r.commit("side/only.ts");
    r.git(["rm", "-q", "side/only.ts"]);
    r.git(["commit", "-q", "-m", "drop"]);
    r.git(["checkout", "-q", "main"]);
    await r.commit("main.ts");
    expect((await r.ask(["side/only.ts", "side"])).never).toEqual(["side", "side/only.ts"]);
    r.git(["merge", "-q", "--no-ff", "-m", "merge", "side"]);
    expect((await r.ask(["side/only.ts", "side", NEVER])).never).toEqual([NEVER]);
  });

  it("begins again when the kept commit is no part of the history", async () => {
    const r = await repository(2);
    const base = r.head();
    await r.commit("abandoned.ts");
    expect((await r.ask(["abandoned.ts"])).never).toEqual([]);
    r.git(["reset", "-q", "--hard", base]);
    await r.commit("other.ts");
    expect((await r.ask(["abandoned.ts", "other.ts"])).never).toEqual(["abandoned.ts"]);
    // A commit that Git holds no more is none either.
    await r.keep({ ...(await r.kept()), commit: "0".repeat(40), paths: ["ghost.ts"] });
    expect((await r.ask(["ghost.ts", "other.ts"])).never).toEqual(["ghost.ts"]);
  });

  it("keeps the repository's own commit, not the one Lervo assembled on it", async () => {
    const r = await repository(2);
    const own = r.head();
    const assembled = await r.commit("store/rule.md");
    const answer = await r.ask(["store/rule.md", NEVER], { assembledCommit: assembled });
    expect(answer).toEqual({ never: [NEVER], undecided: [], health: read });
    expect(await r.kept()).toMatchObject({ commit: own, paths: ["0/file.ts", "1/file.ts"] });
  });

  it("keeps nothing of a history that a fetch cut while it was read", async () => {
    const r = await repository(3);
    await writeFile(resolve(r.root, ".git/shallow"), `${r.git(["rev-parse", "HEAD~1"])}\n`);
    shallow.askedBeforeTheCut = 1;
    expect(await r.ask(["0/file.ts", NEVER])).toEqual({
      ...{ never: [], undecided: [], health: { status: "shallow", waitingDocuments: 0 } },
    });
    await rm(resolve(r.root, ".git/shallow"));
    expect((await r.ask(["0/file.ts", NEVER])).never).toEqual([NEVER]);
  });

  it("answers, and says so, when what it read cannot be kept", async () => {
    const r = await repository(2);
    await mkdir(resolve(r.root, KEPT, "in-the-way"), { recursive: true });
    const answer = await r.ask(["0/file.ts", NEVER]);
    expect(answer.never).toEqual([NEVER]);
    expect(answer.health).toMatchObject({ ...read, notKept: expect.any(String) as string });
  });

  it("takes a damaged file for none", async () => {
    const r = await repository(2);
    await r.ask([NEVER]);
    for (const damaged of [{ paths: ["ghost.ts", 1] }, { commit: "main" }, { schemaVersion: 2 }]) {
      await r.keep({ ...(await r.kept()), paths: ["ghost.ts"], ...damaged });
      expect((await r.ask(["ghost.ts"])).never).toEqual(["ghost.ts"]);
    }
  });
});

describe("a document that names an absent path while history is unread", () => {
  const MISSING = "docs/missing.md";
  const PLAIN = "docs/plain.md";
  const BROKEN = "[gone](gone.md)";

  async function observed() {
    const r = await repository(2);
    await applyInitPlan(await createInitPlan({ root: r.root, projectId: "prj_pathhistory" }));
    await r.commit(MISSING, `# Missing\n\n${BROKEN} beside \`docs/never.json\`.\n`);
    await r.commit(PLAIN, `# Plain\n\n${BROKEN} alone.\n`);
    const observe = async () => {
      const seen = await observeDocumentFreshnessFindings({
        repositoryRoot: r.root,
        now: new Date("2026-12-31T00:00:00.000Z"),
      });
      const paths = seen.findings.map((finding) => finding.documentPath);
      return { ...seen, asked: paths.filter((path) => [MISSING, PLAIN].includes(path)) };
    };
    return { ...r, observe };
  }

  it("is not asked, is counted, and leaves the observation incomplete", async () => {
    const r = await observed();
    // Without the first commit's tree Git cannot say what that commit added.
    const tree = r.git(["rev-parse", "HEAD~3^{tree}"]);
    await rm(resolve(r.root, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true });
    const seen = await r.observe();
    expect(seen.asked).toEqual([PLAIN]);
    expect(seen.complete).toBe(false);
    expect(seen.pathHistory).toMatchObject({
      ...{ status: "unavailable", reasonCode: "freshness_path_history_unreadable" },
      ...{ waitingDocuments: 1 },
    });
  });

  it("is asked about what is gone, and not about what never was, once history is read", async () => {
    const r = await observed();
    const seen = await r.observe();
    expect(seen.asked).toEqual([MISSING, PLAIN]);
    expect(seen.pathHistory).toEqual({ status: "read", waitingDocuments: 0 });
    const finding = seen.findings.find(({ documentPath }) => documentPath === MISSING)!;
    expect(finding.connectedPathChanges.map(({ path }) => path)).toEqual(["docs/gone.md"]);
  });
});
