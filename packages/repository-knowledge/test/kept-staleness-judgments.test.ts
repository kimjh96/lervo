import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  evaluateRepositoryDocumentStaleness,
  type DocumentStalenessInput,
} from "../src/document-staleness-evaluation.js";
import {
  DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  documentFreshnessDependencyDigest,
  type DocumentFreshnessAssessmentV1,
} from "../src/document-freshness-assessment.js";
import {
  gitDocumentStalenessPort,
  type DocumentStalenessGitPort,
} from "../src/document-staleness-git.js";
import { documentTextFacts } from "../src/document-text-facts.js";
import { rememberedFirstParentChanges } from "../src/first-parent-changes.js";
import { lintRepositoryKnowledge } from "../src/index.js";
import { KeptStalenessJudgments } from "../src/kept-staleness-judgments.js";
import { withKeptGitHistory } from "../src/lint-git-history.js";
import { loadRepositoryKnowledgePolicy, REPOSITORY_KNOWLEDGE_POLICY_PATH } from "../src/policy.js";
import { structuralManifestPath } from "../src/structural-projection.js";
import type { KeyedPreparationProjection, RepositoryKnowledgePolicy } from "../src/types.js";

const BUILD = "build-1";
const NOW = new Date("2026-12-31T00:00:00Z");
const PAST_EVERY_REVIEW = new Date("2028-06-01T00:00:00Z");

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function git(root: string, ...args: string[]): string {
  return gitAt("2026-12-01T00:00:00Z", root, ...args);
}

function gitAt(at: string, root: string, ...args: string[]): string {
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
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
  plain: DocumentStalenessGitPort = gitDocumentStalenessPort(root),
) {
  const judgments = new KeptStalenessJudgments(stored, build, rememberedFirstParentChanges(root));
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
  return { report, documents, asked, snapshot: judgments.snapshot() };
}

/** The documents a snapshot holds a judgment of; the other keys start with a separator. */
const judgedIn = (snapshot: KeyedPreparationProjection | null) =>
  snapshot?.entries
    .map(([key]) => key.split("\0")[0]!)
    .filter((path) => path !== "")
    .sort();

const CONNECTED = ["docs/current.md", "docs/recorded.md", "docs/stale.md"];

describe("kept staleness judgments", () => {
  it("answer for every document that did not change, and store nothing again", async () => {
    const root = await repository();
    const first = await evaluated(root, null);
    expect(first.documents).toEqual(CONNECTED);
    expect(first.report.counts).toMatchObject({ current: 1, stale: 2, unevaluated: 1 });
    expect(judgedIn(first.snapshot)).toEqual(Object.keys(TEXTS).sort());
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
    expect(judgedIn(edited.snapshot)).toEqual(Object.keys(TEXTS).sort());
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
    expect(judgedIn(went.snapshot)).toEqual(Object.keys(left).sort());
    const came = await evaluated(root, went.snapshot);
    expect(came.documents).toEqual(["docs/stale.md"]);
  });

  it("say nothing under other connections, or from other code", async () => {
    const root = await repository();
    const { snapshot } = await evaluated(root, null);
    const connections = { connections: "none of src", ignored: () => true };
    const unconnected = await evaluated(root, snapshot, connections);
    expect(unconnected.report.counts).toMatchObject({ evaluated: 0, unevaluated: 4 });
    expect((await evaluated(root, snapshot, {}, "build-2")).documents).toEqual(CONNECTED);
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
    const { snapshot, report: first } = await evaluated(root, null);
    const due = await evaluated(root, snapshot, { now: PAST_EVERY_REVIEW });
    // Each document is due a year after the commit that verified it, and then never again.
    expect(first.nextReviewDueAt).toBe("2027-12-01T00:00:00.000Z");
    expect(due.report.nextReviewDueAt).toBeNull();
    // Nothing connected to a document means no review of it.
    expect(due.documents).toEqual(CONNECTED);
    expect(due.report.counts).toMatchObject({ current: 0, stale: 3, unevaluated: 1 });
    const still = await evaluated(root, due.snapshot, { now: PAST_EVERY_REVIEW });
    expect(still.documents).toEqual([]);
    const clockSetBack = await evaluated(root, due.snapshot);
    expect(clockSetBack.documents).toEqual(CONNECTED);
  });

  it("name the earliest of the reviews that are still ahead", async () => {
    const root = await repository();
    // The commits a week later verify one of the connected documents.
    const texts = { ...TEXTS, "docs/current.md": `${TEXTS["docs/current.md"]}More.\n` };
    await writeFile(resolve(root, "docs/current.md"), texts["docs/current.md"]!);
    gitAt("2026-12-08T00:00:00Z", root, "commit", "-qam", "docs: change one");
    const dueAfter = async (now: string) =>
      (await evaluated(root, null, { texts, now: new Date(now) })).report.nextReviewDueAt;
    expect(await dueAfter("2026-12-31T00:00:00Z")).toBe("2027-12-01T00:00:00.000Z");
    expect(await dueAfter("2027-12-01T00:00:00Z")).toBe("2027-12-08T00:00:00.000Z");
    expect(await dueAfter("2027-12-08T00:00:00Z")).toBeNull();
  });

  it("never hold an answer that evidence could not give", async () => {
    const root = await repository();
    const plain = gitDocumentStalenessPort(root);
    const undated: DocumentStalenessGitPort = {
      ...plain,
      latestPathRevisions: async (...asked) => {
        const latest = await plain.latestPathRevisions(...asked);
        const change = latest.get("docs/current.md")!;
        return latest.set("docs/current.md", { ...change, committedAt: "no time" });
      },
    };
    const first = await evaluated(root, null, {}, BUILD, undated);
    expect(first.report.unknown.map(({ path }) => path)).toEqual(["docs/current.md"]);
    const again = await evaluated(root, first.snapshot);
    expect(again.documents).toEqual(["docs/current.md"]);
    expect(again.report.counts).toMatchObject({ current: 1, unknown: 0 });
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

describe("kept staleness judgments of a document that a review answered", () => {
  const ANSWERED = "docs/stale.md";
  /** Read by the review, though the document does not name it. */
  const READ = "src/read.ts";
  const FOLDER = "src/part";
  const OTHERS = ["docs/recorded.md"];
  const EVERY = ["docs/recorded.md", ANSWERED];

  async function reviewedRepository(): Promise<string> {
    const root = await repository();
    await commit(root, { [READ]: "1\n", [`${FOLDER}/one.ts`]: "1\n" });
    return root;
  }

  /** What a review that read the repository as it is now says of the document. */
  function reviewOf(
    root: string,
    changed: Partial<DocumentFreshnessAssessmentV1> = {},
    read: readonly string[] = [ANSWERED, "src/moved.ts", READ],
  ): Overrides {
    const verificationContractHash = DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT;
    const dependency: DocumentFreshnessAssessmentV1["dependency"] = {
      schemaVersion: 1,
      policyHash: "policy",
      verificationContractHash,
      referenceDigest: "references",
      objects: read.map((path) => ({
        path,
        objectName: git(root, "rev-parse", `HEAD:${path}`),
      })),
      directories: [FOLDER],
      evidence: [],
    };
    const assessment: DocumentFreshnessAssessmentV1 = {
      schemaVersion: 1,
      documentPath: ANSWERED,
      documentHash: inputOf({}).documents.find(({ path }) => path === ANSWERED)!.facts.textHash,
      assessedRevision: git(root, "rev-parse", "HEAD"),
      assessedAt: "2026-12-30T00:00:00.000Z",
      dependency,
      dependencyDigest: documentFreshnessDependencyDigest(dependency),
      evidenceBundleHash: "bundle",
      reviewerIdentity: "reviewer",
      verificationContractHash,
      outcome: "verified_no_change",
      ...changed,
    };
    return { assessments: [assessment], assessmentPolicyHash: "policy" };
  }

  const staleIn = ({ report }: Awaited<ReturnType<typeof evaluated>>) =>
    report.stale.map(({ path }) => path);

  it("answer without Git while nothing changed", async () => {
    const root = await reviewedRepository();
    const review = reviewOf(root);
    const first = await evaluated(root, null, review);
    expect(staleIn(first)).toEqual(OTHERS);
    const again = await evaluated(root, first.snapshot, review);
    expect(staleIn(again)).toEqual(OTHERS);
    expect(again).toMatchObject({ asked: [], snapshot: null });
  });

  it("follow the answer, its policy, and the time without Git", async () => {
    const root = await reviewedRepository();
    const review = reviewOf(root);
    const { snapshot } = await evaluated(root, null, review);
    const without: [what: string, overrides: Overrides][] = [
      ["no answer", {}],
      ["another policy", { ...review, assessmentPolicyHash: "other" }],
      ["no policy", { assessments: review.assessments! }],
      ["an answer about other bytes", reviewOf(root, { documentHash: "other" })],
      ["a time before the answer", { ...review, now: new Date("2026-12-29T00:00:00Z") }],
    ];
    for (const [what, overrides] of without) {
      const after = await evaluated(root, snapshot, overrides);
      expect([what, staleIn(after), after.documents]).toEqual([what, EVERY, []]);
      // The judgment stayed, so the answer has its say again as soon as it is back.
      expect(staleIn(await evaluated(root, after.snapshot, review))).toEqual(OTHERS);
    }
  });

  it("take nothing from an answer that left a connected file unread, or that a newer one replaced", async () => {
    const root = await reviewedRepository();
    const review = reviewOf(root);
    const { snapshot } = await evaluated(root, null, review);
    const unread = reviewOf(root, {}, [ANSWERED, READ]);
    expect(staleIn(await evaluated(root, snapshot, unread))).toEqual(EVERY);
    const aboutOtherBytes = reviewOf(root, { documentHash: "other" });
    const both = (...of: Overrides[]): Overrides => ({
      ...review,
      assessments: of.flatMap(({ assessments }) => assessments!),
    });
    expect(staleIn(await evaluated(root, snapshot, both(aboutOtherBytes, review)))).toEqual(EVERY);
    expect(staleIn(await evaluated(root, snapshot, both(review, aboutOtherBytes)))).toEqual(OTHERS);
  });

  it("take nothing from an answer whose digest is not its own", async () => {
    const root = await reviewedRepository();
    const altered = reviewOf(root, { dependencyDigest: "other" });
    const first = await evaluated(root, null, altered);
    expect(staleIn(first)).toEqual(EVERY);
    // Nothing is kept of the answer: the snapshot is the one of a document without a review.
    expect(first.snapshot).toEqual((await evaluated(root, null)).snapshot);
  });

  it("end a year after the answer, whenever the document's own review was due", async () => {
    const root = await reviewedRepository();
    const review = reviewOf(root);
    const { snapshot } = await evaluated(root, null, review);
    const overdue = { ...review, now: new Date("2027-12-10T00:00:00Z") };
    const later = await evaluated(root, snapshot, overdue);
    expect(later.report.counts).toMatchObject({ current: 1, stale: 2 });
    expect(later.report.nextReviewDueAt).toBe("2027-12-30T00:00:00.000Z");
    const ended = { ...review, now: new Date("2027-12-30T00:00:00Z") };
    const after = await evaluated(root, later.snapshot, ended);
    expect(after.report.counts).toMatchObject({ current: 0, stale: 3 });
    expect(after.report.nextReviewDueAt).toBeNull();
    expect(staleIn(await evaluated(root, after.snapshot, review))).toEqual(OTHERS);
  });

  const commits: [
    what: string,
    stale: string[],
    judged: string[],
    /** Whether the commit touched anything that the judgment or the review rests on. */
    asksGit: boolean,
    change: (root: string) => Promise<unknown>,
  ][] = [
    [
      "a file that nobody read",
      OTHERS,
      [],
      false,
      (root) => commit(root, { "src/other.ts": "1\n" }),
    ],
    [
      "a file that only the review read",
      EVERY,
      [],
      true,
      (root) => commit(root, { [READ]: "2\n" }),
    ],
    [
      "a file in a folder that is still there",
      OTHERS,
      [],
      true,
      (root) => commit(root, { [`${FOLDER}/one.ts`]: "2\n" }),
    ],
    [
      "the last file of a folder",
      EVERY,
      [],
      true,
      async (root) => {
        git(root, "rm", "-rq", FOLDER);
        git(root, "commit", "-qm", "docs: remove");
      },
    ],
    [
      "a connected file",
      EVERY,
      EVERY,
      true,
      (root) => commit(root, { "src/moved.ts": "changed\n" }),
    ],
    [
      "what the review read, and then took that back",
      OTHERS,
      [],
      true,
      async (root) => {
        await commit(root, { [READ]: "2\n" });
        await commit(root, { [READ]: "1\n" });
      },
    ],
  ];
  it.each(commits)(
    "ask again after a commit of %s",
    async (_what, stale, judged, asksGit, change) => {
      const root = await reviewedRepository();
      const review = reviewOf(root);
      const { snapshot } = await evaluated(root, null, review);
      await change(root);
      const after = await evaluated(root, snapshot, review);
      expect(staleIn(after)).toEqual(stale);
      // Git names the document itself for the review, and at its verified commit for a judgment.
      const verified = after.asked.filter(
        (lookup) => !lookup.startsWith(git(root, "rev-parse", "HEAD")),
      );
      expect(
        verified.map((lookup) => lookup.split(":")[1]).filter((path) => path!.endsWith(".md")),
      ).toEqual(judged);
      expect(after.asked.length > 0).toBe(asksGit);
      const settled = await evaluated(root, after.snapshot, review);
      expect(settled).toMatchObject({ asked: [], snapshot: null });
      expect(staleIn(settled)).toEqual(stale);
    },
  );

  it("ask only about the review when a new one came", async () => {
    const root = await reviewedRepository();
    const { snapshot } = await evaluated(root, null);
    const came = await evaluated(root, snapshot, reviewOf(root));
    expect(staleIn(came)).toEqual(OTHERS);
    expect(came.asked).toHaveLength(4);
  });

  it("keep what the last review read, and nothing of one that went", async () => {
    const root = await reviewedRepository();
    const { snapshot } = await evaluated(root, null, reviewOf(root));
    const other = reviewOf(root, {}, [ANSWERED, "src/moved.ts"]);
    const replaced = await evaluated(root, snapshot, other);
    expect(staleIn(replaced)).toEqual(OTHERS);
    expect(replaced.documents).toEqual([ANSWERED]);
    expect(await evaluated(root, replaced.snapshot, other)).toMatchObject({
      ...{ asked: [], snapshot: null },
    });
    const gone = await evaluated(root, replaced.snapshot);
    expect(gone.snapshot).toEqual((await evaluated(root, null)).snapshot);
  });

  it("never let a review answer for a document that is gone", async () => {
    const root = await reviewedRepository();
    const review = reviewOf(root);
    git(root, "rm", "-q", ANSWERED);
    git(root, "commit", "-qm", "docs: remove");
    const { snapshot, asked } = await evaluated(root, null, review);
    expect(asked).not.toEqual([]);
    expect(await evaluated(root, snapshot, review)).toMatchObject({ asked: [] });
    // Nor one that read everything else at this very commit.
    const without = reviewOf(root, {}, ["src/moved.ts", READ]);
    const { report } = await evaluated(root, null, without);
    expect([...report.stale, ...report.unknown].map(({ path }) => path)).toContain(ANSWERED);
  });
});

describe("kept staleness judgments after a commit", () => {
  const RECORD = ".lervo/knowledge/document-normalizations/one.yaml";
  const FOLDER = "docs/folder.md";
  const texts = {
    ...TEXTS,
    [FOLDER]: "# Folder\n\nSee `src/part/`.\n",
    // A link to a document connects nothing, so a commit of that one leaves this one alone.
    "docs/current.md": "# Current\n\nSee `src/kept.ts` and [the folder](folder.md).\n",
  };
  const committed: Overrides = {
    texts,
    normalizationRecords: [{ path: RECORD, outputPaths: ["docs/recorded.md"] }],
  };

  async function committedRepository(): Promise<string> {
    const root = await repository();
    await commit(root, { ...texts, [RECORD]: "one\n", "src/part/deep/one.ts": "1\n" });
    await commit(root, { "src/moved.ts": "3\n" });
    return root;
  }
  const removed = async (root: string, path: string) => {
    git(root, "rm", "-rq", path);
    git(root, "commit", "-qm", "docs: remove");
  };

  const cases: [what: string, again: string[], change: (root: string) => Promise<unknown>][] = [
    ["a file that nothing names", [], (root) => commit(root, { "src/other.ts": "1\n" })],
    ["a connected file", ["docs/current.md"], (root) => commit(root, { "src/kept.ts": "2\n" })],
    [
      "a file deep in a connected folder",
      [FOLDER],
      (root) => commit(root, { "src/part/deep/one.ts": "2\n" }),
    ],
    ["the last file of a connected folder", [FOLDER], (root) => removed(root, "src/part")],
    [
      "a connected file that became a folder",
      ["docs/current.md"],
      async (root) => {
        await rm(resolve(root, "src/kept.ts"));
        await commit(root, { "src/kept.ts/one.ts": "1\n" });
      },
    ],
    [
      "a document, which another one links to",
      [FOLDER],
      (root) => commit(root, { [FOLDER]: "# Folder\n\nOther words.\n" }),
    ],
    [
      "a document, and then took that back",
      ["docs/stale.md"],
      async (root) => {
        await commit(root, { "docs/stale.md": "# Stale\n\nOther words.\n" });
        await commit(root, { "docs/stale.md": TEXTS["docs/stale.md"]! });
      },
    ],
    [
      "the record that verifies a document",
      ["docs/recorded.md"],
      (root) => commit(root, { [RECORD]: "two\n" }),
    ],
    [
      "a connected file on a branch that was merged",
      ["docs/current.md"],
      async (root) => {
        git(root, "checkout", "-qb", "side");
        await commit(root, { "src/kept.ts": "2\n" });
        git(root, "checkout", "-q", "main");
        await commit(root, { "src/other.ts": "1\n" });
        git(root, "merge", "-q", "--no-ff", "-m", "docs: merge", "side");
      },
    ],
  ];
  it.each(cases)("are made again only of what is tied to %s", async (_what, again, change) => {
    const root = await committedRepository();
    const { snapshot } = await evaluated(root, null, committed);
    await change(root);
    const after = await evaluated(root, snapshot, committed);
    expect(after.documents).toEqual(again);
    expect(judgedIn(after.snapshot)).toEqual(Object.keys(texts).sort());
    const settled = await evaluated(root, after.snapshot, committed);
    expect(settled).toMatchObject({ documents: [], snapshot: null });
  });

  it.each([
    ["its .gitmodules", "\tignore = all\n", []],
    ["the Git configuration", "", ["diff.ignoreSubmodules", "all"]],
  ])("are made again of a folder whose submodule moved, though %s hides it", async (...hidden) => {
    const [, ignored, configuration] = hidden;
    const root = await committedRepository();
    const submodule = (revision: string) => {
      git(root, "update-index", "--add", "--cacheinfo", `160000,${revision},src/part/lib`);
      git(root, "commit", "-qm", "chore: move the submodule");
    };
    await commit(root, {
      ".gitmodules": `[submodule "lib"]\n\tpath = src/part/lib\n\turl = ./lib\n${ignored}`,
    });
    if (configuration.length > 0) git(root, "config", ...configuration);
    submodule("1".repeat(40));
    await commit(root, { [FOLDER]: texts[FOLDER] });
    const { snapshot } = await evaluated(root, null, committed);
    submodule("2".repeat(40));
    expect((await evaluated(root, snapshot, committed)).documents).toEqual([FOLDER]);
  });

  it("are not of a document that the commit before had removed", async () => {
    const root = await committedRepository();
    await removed(root, "docs/current.md");
    const { snapshot, report } = await evaluated(root, null, committed);
    expect(report.stale.map(({ path }) => path)).toContain("docs/current.md");
    await commit(root, { "src/other.ts": "1\n" });
    const after = await evaluated(root, snapshot, committed);
    expect(after.documents).toEqual(["docs/current.md"]);
    expect(after.report.unknown.map(({ path }) => path)).toEqual(["docs/current.md"]);
  });

  it("are made again only of what either side touched when the tip is replaced on a later base", async () => {
    const root = await committedRepository();
    const base = git(root, "rev-parse", "HEAD");
    await commit(root, { "src/part/deep/one.ts": "assembled\n" });
    const { snapshot } = await evaluated(root, null, committed);
    git(root, "reset", "-q", "--hard", base);
    await commit(root, { "src/kept.ts": "2\n" });
    await commit(root, { "src/other.ts": "assembled again\n" });
    const after = await evaluated(root, snapshot, committed);
    expect(after.documents).toEqual(["docs/current.md", FOLDER].sort());
    expect(judgedIn(after.snapshot)).toEqual(Object.keys(texts).sort());
  });

  it("are not of a document that the commit gone back to had removed", async () => {
    const root = await committedRepository();
    await removed(root, "docs/current.md");
    await commit(root, { "src/other.ts": "1\n" });
    const { snapshot, report } = await evaluated(root, null, committed);
    expect(report.unknown.map(({ path }) => path)).toContain("docs/current.md");
    git(root, "reset", "-q", "--hard", "HEAD~1");
    const after = await evaluated(root, snapshot, committed);
    expect(after.documents).toContain("docs/current.md");
    expect(after.report.stale.map(({ path }) => path)).toContain("docs/current.md");
  });

  it("are all made again on a line that shares no commit, and without the entry that names one", async () => {
    const root = await committedRepository();
    const { snapshot } = await evaluated(root, null, committed);
    const every = Object.keys(texts).filter((path) => path !== "docs/alone.md");
    const kept = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "-q", "--orphan", "other");
    git(root, "commit", "-qm", "docs: start over");
    expect((await evaluated(root, snapshot, committed)).documents).toEqual(every.sort());
    git(root, "checkout", "-q", kept);
    const unnamed = {
      header: snapshot!.header,
      entries: snapshot!.entries.filter(([key]) => !key.startsWith("\0")),
    };
    expect((await evaluated(root, unnamed, committed)).documents).toEqual(every.sort());
  });
});

describe("a lint that keeps staleness judgments", () => {
  /** What a lint that keeps its readings says of staleness, checked against one that keeps none. */
  async function staleIn(root: string): Promise<string[]> {
    const kept = await lintRepositoryKnowledge(root, { preparationCache: "reuse" });
    const fresh = await lintRepositoryKnowledge(root);
    expect(kept.documentStaleness).toEqual(fresh.documentStaleness);
    expect(kept.issues).toEqual(fresh.issues);
    return kept.issues.filter(({ code }) => code === "document_stale").map(({ path }) => path);
  }

  /** Undone after each case, so that nothing but the case itself differs from what was kept. */
  type Change = (root: string) => Promise<() => Promise<void>>;

  const policyWith =
    (changed: (policy: RepositoryKnowledgePolicy) => Partial<RepositoryKnowledgePolicy>): Change =>
    async (root) => {
      const path = resolve(root, REPOSITORY_KNOWLEDGE_POLICY_PATH);
      const before = await readFile(path, "utf8");
      const policy = await loadRepositoryKnowledgePolicy(root);
      await writeFile(path, JSON.stringify({ ...policy, ...changed(policy) }));
      return () => writeFile(path, before);
    };
  const cases: [name: string, unconnected: string, change: Change][] = [
    [
      "nothing is left at the root that a path could start from",
      "docs/weak.md",
      async (root) => {
        const aside = await mkdtemp(resolve(tmpdir(), "lervo-staleness-aside-"));
        roots.push(aside);
        await rename(resolve(root, "extra"), resolve(aside, "extra"));
        return () => rename(resolve(aside, "extra"), resolve(root, "extra"));
      },
    ],
    [
      "the policy excludes a path",
      "docs/deep.md",
      policyWith(({ exclude }) => ({ exclude: [...exclude, "src/pub/deep.ts"] })),
    ],
    [
      "the publication root holds a path",
      "docs/deep.md",
      policyWith(() => ({ publicationRoot: "src/pub" })),
    ],
    [
      "a generation recorded a path",
      "docs/deep.md",
      async (root) => {
        const manifest = resolve(root, structuralManifestPath);
        await mkdir(dirname(manifest), { recursive: true });
        const compiler = {
          ...{ id: "lervo.structural", version: "2", capability: "bounded_read_only_no_tools" },
        };
        await writeFile(
          manifest,
          JSON.stringify({
            ...{ schemaVersion: 2, generationId: "kgen_1", projectId: "prj_staleness" },
            ...{ sourceSnapshotId: "ksnap_1", compiler },
            outputs: [{ path: "src/pub/deep.ts", contentHash: `sha256:${"0".repeat(64)}` }],
          }),
        );
        return () => rm(manifest);
      },
    ],
  ];

  it("answers from the stored judgments of the last commit, also where one changed", async () => {
    const root = await repository();
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_staleness" }));
    await commit(root, {});
    const stale = ["docs/recorded.md", "docs/stale.md"];
    expect(await staleIn(root)).toEqual(stale);
    await commit(root, { "src/kept.ts": "2\n" });
    const more = ["docs/current.md", ...stale];
    expect(await staleIn(root)).toEqual(more);
    // The bytes of the document are the ones the first lint judged otherwise.
    expect(await staleIn(root)).toEqual(more);
    await commit(root, { "src/other.ts": "1\n" });
    expect(await staleIn(root)).toEqual(more);
  });

  it("judges again whenever what connects a document changes", async () => {
    const root = await repository();
    await applyInitPlan(await createInitPlan({ root, projectId: "prj_staleness" }));
    await commit(root, {
      "docs/weak.md": "# Weak\n\nSee `extra/tool`.\n",
      "docs/deep.md": "# Deep\n\nSee `src/pub/deep.ts`.\n",
      "extra/tool": "1\n",
      "src/pub/deep.ts": "1\n",
    });
    await commit(root, { "extra/tool": "2\n", "src/pub/deep.ts": "2\n" });
    const stale = ["docs/deep.md", "docs/recorded.md", "docs/stale.md", "docs/weak.md"];
    for (const [name, unconnected, change] of cases) {
      expect([name, await staleIn(root)]).toEqual([name, stale]);
      const undo = await change(root);
      const left = stale.filter((path) => path !== unconnected);
      expect([name, await staleIn(root)]).toEqual([name, left]);
      await undo();
    }
  }, 120_000);
});
