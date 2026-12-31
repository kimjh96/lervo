import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  evaluateRepositoryDocumentStaleness,
  type DocumentStalenessInput,
} from "../src/document-staleness-evaluation.js";
import { gitDocumentStalenessPort } from "../src/document-staleness-git.js";
import { documentTextFacts } from "../src/document-text-facts.js";
import { KeptStalenessJudgments } from "../src/kept-staleness-judgments.js";
import { withKeptGitHistory } from "../src/lint-git-history.js";
import type { KeyedPreparationProjection } from "../src/types.js";

const BUILD = "build-1";
const NOW = new Date("2026-12-31T00:00:00Z");
const PAST_EVERY_REVIEW = new Date("2028-06-01T00:00:00Z");

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function git(root: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  const at = "2026-12-01T00:00:00Z";
  return execFileSync("git", [...identity, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
  }).trim();
}

async function commit(root: string, files: Record<string, string>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true });
    await writeFile(resolve(root, path), content);
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "docs: change");
  return git(root, "rev-parse", "HEAD");
}

const TEXTS: Record<string, string> = {
  "docs/current.md": "# Current\n\nSee `src/kept.ts`.\n",
  "docs/stale.md": "# Stale\n\nSee `src/moved.ts`.\n",
  "docs/alone.md": "# Alone\n",
  "docs/recorded.md": "# Recorded\n\nSee `src/moved.ts`.\n",
};

/** One current, two stale, and one document that nothing is connected to. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-staleness-judgments-"));
  roots.push(root);
  git(root, "init", "-q", "-b", "main");
  await commit(root, { ...TEXTS, "src/kept.ts": "1\n", "src/moved.ts": "1\n" });
  await commit(root, { "src/moved.ts": "2\n" });
  return root;
}

type Overrides = Partial<Omit<DocumentStalenessInput, "documents" | "git" | "connections">> & {
  texts?: Record<string, string>;
  /** Null leaves them unnamed. */
  connections?: string | null;
};

function inputOf({
  texts = TEXTS,
  connections = "all",
  ...overrides
}: Overrides): Omit<DocumentStalenessInput, "git"> {
  return {
    coverage: "complete",
    documents: Object.entries(texts).map(([path, content]) => ({
      path,
      facts: documentTextFacts({ path, content, byteCount: Buffer.byteLength(content) }),
    })),
    normalizationRecords: [],
    ignored: () => false,
    topLevel: () => true,
    ...(connections === null ? {} : { connections }),
    now: NOW,
    ...overrides,
  };
}

/** One evaluation over what an earlier one kept, with the objects it asked Git about. */
async function evaluated(
  root: string,
  stored: KeyedPreparationProjection | null,
  overrides: Overrides = {},
  build = BUILD,
) {
  const judgments = new KeptStalenessJudgments(stored, build);
  const plain = gitDocumentStalenessPort(root);
  const asked: string[] = [];
  const input = inputOf(overrides);
  const report = await evaluateRepositoryDocumentStaleness({
    ...input,
    git: {
      ...plain,
      objectNames: (lookups) => {
        asked.push(...lookups);
        return plain.objectNames(lookups);
      },
      judgments,
    },
  });
  // The answer never depends on what was kept.
  expect(report).toEqual(await evaluateRepositoryDocumentStaleness({ ...input, git: plain }));
  const documents = [...new Set(asked.map((lookup) => lookup.slice(lookup.indexOf(":") + 1)))]
    .filter((path) => path.endsWith(".md"))
    .sort();
  return { report, documents, snapshot: judgments.snapshot() };
}

const CONNECTED = ["docs/current.md", "docs/recorded.md", "docs/stale.md"];

describe("kept staleness judgments", () => {
  it("answer for every document that did not change, and store nothing again", async () => {
    const root = await repository();
    const first = await evaluated(root, null);
    expect(first.documents).toEqual(CONNECTED);
    expect(first.report.counts).toMatchObject({ current: 1, stale: 2, unevaluated: 1 });
    expect(first.snapshot?.entries).toHaveLength(4);
    const again = await evaluated(root, first.snapshot);
    expect(again.documents).toEqual([]);
    expect(again.snapshot).toBeNull();
  });

  it("leave only an edited document to judge, whichever way its answer goes", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const texts = { ...TEXTS, "docs/current.md": "# Current\n\nSee `src/moved.ts`.\n" };
    const edited = await evaluated(root, snapshot, { texts });
    expect(edited.documents).toEqual(["docs/current.md"]);
    expect(edited.report.stale.map(({ path }) => path)).toEqual(CONNECTED);
    expect(edited.snapshot?.entries).toHaveLength(4);
    const back = await evaluated(root, edited.snapshot);
    expect(back.documents).toEqual(["docs/current.md"]);
    expect(back.report.counts).toMatchObject({ current: 1, stale: 2 });
  });

  it("forget a document that went, and judge one that came", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const { "docs/stale.md": _gone, ...left } = TEXTS;
    const went = await evaluated(root, snapshot, { texts: left });
    expect(went.documents).toEqual([]);
    expect(went.snapshot?.entries).toHaveLength(3);
    const came = await evaluated(root, went.snapshot);
    expect(came.documents).toEqual(["docs/stale.md"]);
  });

  it("say nothing after a commit, under other connections, or from other code", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const connections = { connections: "none of src", ignored: () => true };
    const unconnected = await evaluated(root, snapshot, connections);
    expect(unconnected.report.counts).toMatchObject({ evaluated: 0, unevaluated: 4 });
    expect((await evaluated(root, snapshot, {}, "build-2")).documents).toEqual(CONNECTED);
    await commit(root, { "src/kept.ts": "2\n" });
    const after = await evaluated(root, snapshot);
    expect(after.documents).toEqual(CONNECTED);
    expect(after.report.counts).toMatchObject({ current: 0, stale: 3 });
  });

  it("say nothing once a record that verifies a document came", async () => {
    const root = await repository();
    const record = ".lervo/knowledge/document-normalizations/one.yaml";
    await commit(root, { [record]: "one\n" });
    const { snapshot, report } = await evaluated(root, null);
    expect(report.counts).toMatchObject({ stale: 2 });
    const verified = await evaluated(root, snapshot, {
      normalizationRecords: [{ path: record, outputPaths: ["docs/recorded.md"] }],
    });
    expect(verified.report.stale.map(({ path }) => path)).toEqual(["docs/stale.md"]);
  });

  it("hold until a review is due, and again once it is", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const due = await evaluated(root, snapshot, { now: PAST_EVERY_REVIEW });
    // Nothing connected to a document means no review of it.
    expect(due.documents).toEqual(CONNECTED);
    expect(due.report.counts).toMatchObject({ current: 0, stale: 3, unevaluated: 1 });
    const still = await evaluated(root, due.snapshot, { now: PAST_EVERY_REVIEW });
    expect(still.documents).toEqual([]);
    const clockSetBack = await evaluated(root, due.snapshot);
    expect(clockSetBack.documents).toEqual(CONNECTED);
  });

  it("are not taken where nobody names the connections, or an entry is not one", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const unnamed = await evaluated(root, snapshot, { connections: null });
    expect(unnamed.documents).toEqual(CONNECTED);
    expect(unnamed.snapshot).toBeNull();
    const spoiled = {
      header: snapshot!.header,
      entries: snapshot!.entries.map(([key, value]): [string, unknown] =>
        key.startsWith("docs/stale.md") ? [key, { status: "stale" }] : [key, value],
      ),
    };
    expect((await evaluated(root, spoiled)).documents).toEqual(["docs/stale.md"]);
  });

  it("are about the commit that was HEAD first, when HEAD moves meanwhile", async () => {
    const root = await repository();
    const input = inputOf({});
    const plain = gitDocumentStalenessPort(root);
    const before = await evaluateRepositoryDocumentStaleness({ ...input, git: plain });
    const { value, unstoredHistories } = await withKeptGitHistory(root, (kept) =>
      evaluateRepositoryDocumentStaleness({
        ...input,
        git: {
          ...kept,
          headRevision: async () => {
            const head = await kept.headRevision();
            await commit(root, { "docs/stale.md": "# Stale\n\nVerified again.\n" });
            return head;
          },
        },
      }),
    );
    // The histories moved while they were read, so nothing is kept of them, and it is said.
    expect(unstoredHistories.map(({ cache }) => cache)).toEqual([
      "document-revisions",
      "staleness-judgments",
    ]);
    expect(value).toEqual(before);
  });
});
