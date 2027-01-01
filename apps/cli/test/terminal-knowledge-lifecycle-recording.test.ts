import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import {
  applyInitPlan,
  createInitPlan,
  loadDecisionTaxonomy,
  resolveProjectPaths,
} from "@lervo/project";
import { openProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  DOCUMENT_ANSWERS_UNREAD,
  DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT,
  documentFreshnessDependencyDigest,
  type DocumentFreshnessAssessmentV1,
  type DocumentFreshnessDependencyWitness,
  createDocumentRouteClassificationRequest,
  createRepositoryLayoutMigrationPlan,
  createDocumentRouteClassificationRecords,
  documentRouteClassificationStatePath,
  PREPARATION_CACHE_DIRECTORY,
  recordDocumentRouteClassifications,
  sha256,
} from "@lervo/repository-knowledge";

import { readRecordedKnowledgeLifecycle } from "../src/terminal-knowledge-lifecycle-cache.js";
import { readStoppedPreparationAttention } from "../src/stopped-preparation-attention.js";
import {
  inspectDeclaredTurnKnowledgeGates,
  inspectTerminalRepositoryKnowledge,
  recordRepositoryKnowledgeLifecycle,
} from "../src/terminal-knowledge-lifecycle-inspection.js";
import { inspectionScan } from "../src/terminal-knowledge-lifecycle-readings.js";
import { captureTerminalRepositorySnapshot } from "../src/terminal-repository-snapshot.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("tells a recording the files moved past from one that was kept (ADR-0923)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-recording-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_recording" }));
  const before = await captureTerminalRepositorySnapshot(root);
  await writeFile(resolve(root, "changed.md"), "# Changed\n\nWhile the inspection ran.\n");

  // The revision the refresh captured is no longer the repository's: nothing is kept.
  expect(await recordRepositoryKnowledgeLifecycle(root, before.revision, () => undefined)).toEqual({
    status: "repository_changed",
  });
  expect(await readRecordedKnowledgeLifecycle({ root, repository: before })).toBeNull();

  const after = await captureTerminalRepositorySnapshot(root);
  expect(await recordRepositoryKnowledgeLifecycle(root, after.revision, () => undefined)).toEqual({
    status: "recorded",
  });
  expect(await readRecordedKnowledgeLifecycle({ root, repository: after })).toMatchObject({
    current: true,
  });
});

const LAYOUT = ".lervo/knowledge/document-layout.yaml";

it.each<[string, (root: string) => () => void]>([
  [
    "the layout, which only the steps read, put back",
    (root) => rewritten(root, LAYOUT, (text) => `${text}# Another\n`),
  ],
  ["a document put back", (root) => rewritten(root, "guide.md", () => "# Other\n")],
  ["a file written again as it was", (root) => rewritten(root, "guide.md", (text) => text)],
  [
    "a file that the revision leaves out, put back",
    (root) => rewritten(root, ".vercel/notes.md", () => "# Other\n"),
  ],
  [
    "a document that came and went",
    (root) => {
      writeFileSync(resolve(root, "extra.md"), "# Extra\n");
      return () => rmSync(resolve(root, "extra.md"));
    },
  ],
])("records nothing that %s was read for", async (_name, change) => {
  const root = await inspectedRepository();
  const repository = await captureTerminalRepositorySnapshot(root);
  const { revision } = repository;
  const recorded = () => readRecordedKnowledgeLifecycle({ root, repository });

  // The first readings are kept once the scan ended and before the steps run.
  let putBack: (() => void) | null = change(root);
  const keepReadings = () => {
    putBack?.();
    putBack = null;
  };
  const input = { root, repository };
  await inspectTerminalRepositoryKnowledge({ ...input, keepReadings });
  expect(putBack).toBeNull();
  expect((await captureTerminalRepositorySnapshot(root)).revision).toBe(revision);
  expect(await recorded()).toBeNull();
});

it.each([
  ["the revision holds", LAYOUT],
  ["the revision leaves out", ".vercel/notes.md"],
])(
  "tells the resident that a file %s was written after the scan and put back",
  async (_name, path) => {
    const root = await inspectedRepository();
    const { revision } = await captureTerminalRepositorySnapshot(root);
    let first = true;
    const outcome = await recordRepositoryKnowledgeLifecycle(root, revision, () => {
      if (first) rewritten(root, path, (text) => `${text}# Another\n`)();
      first = false;
    });
    // Not "not_recorded", after which the resident waits an hour before it tries again.
    expect(outcome).toEqual({ status: "repository_changed" });
    expect((await captureTerminalRepositorySnapshot(root)).revision).toBe(revision);
  },
);

it("records an inspection that read a file the revision leaves out", async () => {
  const root = await inspectedRepository();
  const repository = await captureTerminalRepositorySnapshot(root);
  expect(Object.keys(repository.files)).not.toContain(".vercel/notes.md");
  const { scan } = await inspectionScan({ root });
  expect(scan.sources.map(({ path }) => path)).toContain(".vercel/notes.md");
  await inspectTerminalRepositoryKnowledge({ root, repository });
  expect(await readRecordedKnowledgeLifecycle({ root, repository })).toMatchObject({
    current: true,
  });
});

it("does not call a file changed that it could not look at", async () => {
  const root = await inspectedRepository();
  const folder = resolve(root, ".vercel");
  const { revision } = await captureTerminalRepositorySnapshot(root);
  try {
    const close = () => chmodSync(folder, 0o000);
    expect(await recordRepositoryKnowledgeLifecycle(root, revision, close)).toMatchObject({
      status: "not_recorded",
      code: expect.stringContaining("EACCES") as string,
    });
  } finally {
    chmodSync(folder, 0o700);
  }
});

it("names the code of the cause first where the error itself carries none", async () => {
  const root = await inspectedRepository();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  const cause = Object.assign(new Error("refused"), { code: "EACCES" });
  const wrapped = new Error("The readings were not kept.", { cause });
  const refuse = () => {
    throw wrapped;
  };
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, refuse)).toEqual({
    status: "not_recorded",
    code: `${cause.code}: ${wrapped.message}`,
  });
});

it("records nothing, and names the step, where one step could not finish", async () => {
  const root = await inspectedRepository();
  // Only the steps read the layout, and its bytes stay as they are from start to end.
  writeFileSync(resolve(root, LAYOUT), "{");
  const repository = await captureTerminalRepositorySnapshot(root);
  expect(
    await recordRepositoryKnowledgeLifecycle(root, repository.revision, () => undefined),
  ).toMatchObject({
    status: "not_recorded",
    code: expect.stringMatching(/^repository_layout_inspection_failed: ./u) as string,
  });
  expect(await readRecordedKnowledgeLifecycle({ root, repository })).toBeNull();
});

it("lets a gate take the resident's record, whatever a claim cites (ADR-1177)", async () => {
  const root = await inspectedRepository();
  await writeClaimOnMissingUnit(root);
  const repository = await captureTerminalRepositorySnapshot(root);
  const { revision } = repository;
  expect(await recordRepositoryKnowledgeLifecycle(root, revision, () => undefined)).toEqual({
    status: "recorded",
  });
  const { issues } = (await readRecordedKnowledgeLifecycle({ root, repository }))!;
  expect(await gates(root)).toEqual({ issues, inspected: false });
});

it("inspects again once a verdict on a document's place has arrived (ADR-1177)", async () => {
  const root = await inspectedRepository();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  const record = () => recordRepositoryKnowledgeLifecycle(root, revision, () => undefined);
  expect(await record()).toEqual({ status: "recorded" });
  const before = await gates(root);
  expect(before.inspected).toBe(false);
  expect(before.issues.map(({ code }) => code)).not.toContain("repository_layout_review_required");

  await classifyDeferredDocument(root);
  const repository = await captureTerminalRepositorySnapshot(root);
  expect(repository.revision).toBe(revision);
  expect(await readRecordedKnowledgeLifecycle({ root, repository })).toMatchObject({
    current: false,
  });
  const after = await gates(root);
  expect(after.inspected).toBe(true);
  expect(after.issues.map(({ code }) => code)).toContain("repository_layout_review_required");
});

it("records nothing that a verdict arrived during (ADR-1177)", async () => {
  const root = await inspectedRepository();
  const { revision } = await captureTerminalRepositorySnapshot(root);
  let first = true;
  const outcome = await recordRepositoryKnowledgeLifecycle(root, revision, () => {
    if (first) writeState(root, documentRouteClassificationStatePath, "{}");
    first = false;
  });
  expect(outcome).toEqual({ status: "repository_changed" });
});

it("records nothing while the store that proves a review's answer cannot be read", async () => {
  const root = await inspectedRepository();
  await (await openProjectStorage(root)).close();
  writeState(
    root,
    resolve(resolveProjectPaths(root).knowledgeState, "document-freshness-assessments.json"),
    keptAnswerAbout("guide.md"),
  );
  const repository = await captureTerminalRepositorySnapshot(root);
  const record = () =>
    recordRepositoryKnowledgeLifecycle(root, repository.revision, () => undefined);
  const history = resolveProjectPaths(root).data;
  chmodSync(history, 0o000);
  try {
    expect(await record()).toEqual({
      status: "not_recorded",
      code: expect.stringMatching(
        new RegExp(`^${DOCUMENT_ANSWERS_UNREAD}: [\\w.:-]+$`, "u"),
      ) as string,
    });
    const { issues, advisories } = await inspectTerminalRepositoryKnowledge({ root, repository });
    expect(issues.map(({ code }) => code)).not.toContain(DOCUMENT_ANSWERS_UNREAD);
    expect(advisories.map(({ code }) => code)).toContain(DOCUMENT_ANSWERS_UNREAD);
    expect(await readRecordedKnowledgeLifecycle({ root, repository })).toBeNull();
  } finally {
    chmodSync(history, 0o700);
  }
  expect(await record()).toEqual({ status: "recorded" });
});

/** The file of settled answers with one about `path`, as the background keeps it. */
function keptAnswerAbout(path: string): string {
  const contract = DOCUMENT_FRESHNESS_ASSESSMENT_CONTRACT;
  const dependency: DocumentFreshnessDependencyWitness = {
    ...{ schemaVersion: 1, policyHash: sha256("policy"), verificationContractHash: contract },
    ...{ referenceDigest: sha256("references"), objects: [], evidence: [] },
  };
  const assessment: DocumentFreshnessAssessmentV1 = {
    ...{ schemaVersion: 1, documentPath: path, documentHash: sha256("document") },
    ...{ assessedRevision: "a".repeat(40), assessedAt: "2026-12-01T00:00:00.000Z" },
    ...{ dependency, dependencyDigest: documentFreshnessDependencyDigest(dependency) },
    ...{ evidenceBundleHash: sha256("evidence"), reviewerIdentity: "reviewer" },
    ...{ verificationContractHash: contract, outcome: "verified_no_change" },
  };
  const record = { receiptHash: sha256(canonicalJson(assessment)), assessment };
  return JSON.stringify({ schemaVersion: 1, records: [record] });
}

/** The gates of a declared turn's end, and whether they were inspected for it. */
async function gates(root: string) {
  let inspected = false;
  const issues = await inspectDeclaredTurnKnowledgeGates({
    root,
    repository: await captureTerminalRepositorySnapshot(root),
    keepReadings: () => void (inspected = true),
  });
  return { issues, inspected };
}

/** Records that the first document waiting for a place belongs to a configured route. */
async function classifyDeferredDocument(root: string): Promise<void> {
  const taxonomy = await loadDecisionTaxonomy(root);
  const waiting = (await createRepositoryLayoutMigrationPlan({ repositoryRoot: root }))
    .deferredDocuments[0]!;
  const { subject, path, contentHash } = waiting;
  const content = readFileSync(resolve(root, path), "utf8");
  const { request, requestDigest } = createDocumentRouteClassificationRequest({
    taxonomy,
    documents: [{ subject, path, contentHash, content, workspacePackage: null }],
  });
  const verdict = { path, contentHash, outcome: "route", roleId: null, rationale: "A guide." };
  await recordDocumentRouteClassifications({
    files: {
      read: () => Promise.resolve(null),
      replace: (at, _maximumBytes, value) =>
        Promise.resolve(writeState(root, at, JSON.stringify(value))),
    },
    records: createDocumentRouteClassificationRecords({
      ...{ request, requestDigest, provider: "codex", responseDigest: sha256("answer") },
      verdicts: [{ ...verdict, outcome: "route", routeId: taxonomy.routes[0]!.id }],
      ...{ observationArtifactHash: null, classifiedAt: new Date() },
    }),
    liveClassificationIds: new Set(),
  });
}

function writeState(root: string, path: string, text: string): void {
  mkdirSync(dirname(resolve(root, path)), { recursive: true });
  writeFileSync(resolve(root, path), text);
}

/** Stores a claim whose cited unit is nowhere in the repository. */
async function writeClaimOnMissingUnit(root: string): Promise<void> {
  const claimId = `claim_${"a".repeat(24)}`;
  const statement = "Rests on an event.";
  const folder = resolve(root, ".lervo/knowledge/claims");
  await mkdir(folder, { recursive: true });
  // JSON is YAML too.
  await writeFile(
    resolve(folder, `${claimId}.yaml`),
    JSON.stringify({
      ...{ schemaVersion: 1, claimId, conceptId: "concept_missing" },
      ...{ statement, statementDigest: sha256(statement) },
      ...{ evidenceUnitVersionIds: ["unit_version_gone"], evidenceUnitIds: ["unit_gone"] },
      ...{ assurance: "human_reviewed", freshness: "current", reviewId: "review_cited" },
    }),
  );
}

async function inspectedRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-put-back-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_put_back" }));
  await writeFile(resolve(root, "guide.md"), "# Guide\n");
  // A scan reads this folder and a capture leaves it out.
  await mkdir(resolve(root, ".vercel"));
  await writeFile(resolve(root, ".vercel/notes.md"), "# Notes\n");
  return root;
}

/** Writes a file and gives what puts its bytes back. */
function rewritten(root: string, path: string, to: (text: string) => string): () => void {
  const target = resolve(root, path);
  const text = readFileSync(target, "utf8");
  writeFileSync(target, to(text));
  return () => writeFileSync(target, text);
}

it("leaves for attention what it could not store, until a later try stores it (ADR-0838)", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-lifecycle-unstored-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_lifecycle_unstored" }));
  await writeFile(resolve(root, "guide.md"), "# Guide\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  const identity = ["-c", "user.name=Developer", "-c", "user.email=author@example.com"];
  execFileSync("git", [...identity, "commit", "-qm", "docs: start"], { cwd: root });

  let edits = 0;
  /** Edits a file, so that the inspection has something new to store, and runs it. */
  const inspectAfterEdit = async (by: "resident" | "command") => {
    await writeFile(resolve(root, "main.ts"), `export const value = ${(edits += 1)};\n`);
    const repository = await captureTerminalRepositorySnapshot(root);
    const told: string[] = [];
    const keepReadings = (unstored: readonly { cache: string }[]) =>
      told.push(...unstored.map(({ cache }) => cache));
    if (by === "resident")
      await recordRepositoryKnowledgeLifecycle(root, repository.revision, keepReadings);
    else
      await inspectTerminalRepositoryKnowledge({
        root,
        repository,
        keepReadings,
      });
    return told.sort();
  };
  const shown = async () =>
    (await readStoppedPreparationAttention([root]))
      .map(({ detail }) => detail?.split(" · ")[0])
      .sort();
  const caches = [
    "author-histories",
    "document-facts",
    "document-revisions",
    "file-reads",
    "source-units",
    "staleness-judgments",
  ];
  const folder = resolve(root, PREPARATION_CACHE_DIRECTORY);
  await mkdir(dirname(folder), { recursive: true });
  await writeFile(folder, "not a folder\n");

  for (const by of ["resident", "command"] as const) {
    expect(await inspectAfterEdit(by)).toEqual(caches);
    expect(await shown()).toEqual(caches);
  }
  await rm(folder);
  expect(await inspectAfterEdit("resident")).toEqual([]);
  expect(await shown()).toEqual([]);
}, 60_000);
