import { rm, symlink } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import {
  lintRepositoryKnowledge,
  observeDocumentFreshnessFindings,
  readDocumentFreshnessAssessments,
  sha256,
} from "@lervo/repository-knowledge";
import { buildFreshnessEvidenceBundle } from "../src/freshness-evidence-bundle.js";
import {
  captureFreshnessDependencies,
  freshnessDependenciesCurrent,
} from "../src/freshness-dependencies.js";
import {
  listFreshnessCandidates,
  readFreshnessCycleState,
  writeFreshnessCycleState,
  writeFreshnessCandidate,
  listFreshnessHolds,
  writeFreshnessHold,
} from "../src/freshness-state-store.js";
import { nextFreshnessDebt } from "../src/freshness-debt-state.js";
import { applyVerifiedFreshness } from "../src/freshness-auto-apply.js";
import { recoverFreshnessCandidates } from "../src/freshness-candidate-recovery.js";
import { inspectDocumentFreshnessStatus } from "../src/freshness-status-report.js";
import { runDocumentFreshnessCycle } from "../src/freshness-stage.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";
import { freshnessFixture, type FreshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

/** AGENTS.md invariant 5: documents a test treats as Lervo-managed; every other one is user-owned. */
const ownership = vi.hoisted(() => ({ managed: new Set<string>() }));
vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const { lervoManagedDocuments } = await import("./freshness-ownership.js");
  return lervoManagedDocuments(
    await importOriginal<typeof import("@lervo/repository-knowledge")>(),
    ownership.managed,
  );
});

const fixtures: FreshnessFixture[] = [];
afterEach(async () => {
  ownership.managed.clear();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});
async function setup(version: 4 | 5 = 4) {
  const f = await freshnessFixture(version);
  fixtures.push(f);
  return f;
}
async function history(f: FreshnessFixture, directory = false) {
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    "docs/specs/runtime.md",
    `# Runtime\n\nThe runtime stays alive. See \`src/${directory ? "" : "runtime.ts"}\`.\n`,
  );
  await f.commit("document the runtime");
  await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
  await f.commit("add a counter without changing the documented claim");
  await f.queueSuspicion(
    "docs/specs/runtime.md",
    directory ? "src" : "src/runtime.ts",
    directory ? "src/runtime.ts" : null,
  );
  const observed = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  if (observed.status !== "observed") throw new Error("Finding observation unavailable");
  const finding = observed.findings.find((item) => item.documentPath === "docs/specs/runtime.md")!;
  expect(finding).toBeDefined();
  return finding;
}

it("expands a changed directory into hash-bound child evidence", async () => {
  const f = await setup();
  const finding = await history(f, true);
  const { bundle, evidence } = await buildFreshnessEvidenceBundle({
    repositoryRoot: f.root,
    finding,
    content: Buffer.from(await f.read(finding.documentPath)),
  });
  expect(bundle.coverage.status).toBe("ready");
  expect(bundle.directories[0]).toMatchObject({
    path: "src",
    examined: 1,
    omitted: 0,
    nextCursor: null,
  });
  expect(bundle.changedPaths[0]).toMatchObject({
    path: "src/runtime.ts",
    beforeHash: expect.any(String),
    afterHash: expect.any(String),
  });
  expect(evidence[0]!.text).toContain("count = 2");
  expect(await f.providerCalls()).toEqual([]);
});

it("keeps evidence for a large file", async () => {
  const f = await setup();
  const finding = await history(f);
  await f.write(
    "src/runtime.ts",
    Array.from({ length: 3_000 }, (_, i) => `export const count${i} = ${i};`).join("\n"),
  );
  await f.commit("large source change");
  const current = { ...finding, currentRevision: (await f.git(["rev-parse", "HEAD"])).trim() };
  const first = await buildFreshnessEvidenceBundle({
    repositoryRoot: f.root,
    finding: current,
    content: Buffer.from(await f.read(finding.documentPath)),
  });
  expect(first.bundle.evidenceTruncated).toBe(true);
  expect(first.evidence).toHaveLength(1);
  expect(first.bundle.changedPaths[0]!.excerpts).toHaveLength(40);
});

it("takes no binary and no symlink data from a changed directory", async () => {
  const f = await setup();
  const finding = await history(f, true);
  await f.write("src/binary.bin", "binary\0data");
  await symlink("runtime.ts", `${f.root}/src/link.ts`);
  await f.commit("unsupported source objects");
  const next = await buildFreshnessEvidenceBundle({
    repositoryRoot: f.root,
    finding: { ...finding, currentRevision: (await f.git(["rev-parse", "HEAD"])).trim() },
    content: Buffer.from(await f.read(finding.documentPath)),
  });
  expect(next.bundle.coverage.status).toBe("unavailable");
  expect(
    next.evidence.some((item) => item.path.endsWith("binary.bin") || item.path.endsWith("link.ts")),
  ).toBe(false);
});

// Four full worker runs take 4 to 5 seconds on an unloaded Mac, past the 5-second default.
it(
  "settles no-change only after an independent schema-5 assessment and invalidates on a new change",
  { timeout: 60_000 },
  async () => {
    const f = await setup(5);
    await history(f);
    await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
    await f.cycle();
    expect((await listFreshnessCandidates(f.root))[0]!.state).toBe("generated");
    expect(await readDocumentFreshnessAssessments(f.root)).toEqual([]);
    await f.cycle();
    const records = await readDocumentFreshnessAssessments(f.root);
    expect(records).toHaveLength(1);
    expect(records[0]!.assessment.assessedRevision).toMatch(/^[a-f0-9]{40}$/u);
    expect((await f.providerCalls()).map((call) => call.task)).toEqual([
      "document_freshness_candidate",
      "document_freshness_assessment_review",
    ]);
    // ADR-0604: the assessment reviewer answers its verdict only; Lervo binds the exact hashes.
    expect((await f.providerCalls()).every((call) => call.offersIdentifiers === false)).toBe(true);
    const current = await observeDocumentFreshnessFindings({
      repositoryRoot: f.root,
      now: new Date(testNow()),
    });
    expect(
      current.status === "observed" &&
        current.findings.some((item) => item.documentPath === "docs/specs/runtime.md"),
    ).toBe(false);
    // ADR-0716: an uncommitted edit belongs to its turn; only a checked change queues a suspicion.
    await f.write("src/runtime.ts", "export const alive = false;\n");
    const dirty = await observeDocumentFreshnessFindings({
      repositoryRoot: f.root,
      now: new Date(testNow()),
    });
    expect(
      dirty.status === "observed" &&
        dirty.findings.some((item) => item.documentPath === "docs/specs/runtime.md"),
    ).toBe(false);
    await f.commit("change the documented behavior");
    await f.queueSuspicion("docs/specs/runtime.md", "src/runtime.ts");
    const stale = await observeDocumentFreshnessFindings({
      repositoryRoot: f.root,
      now: new Date(testNow()),
    });
    expect(
      stale.status === "observed" &&
        stale.findings.some((item) => item.documentPath === "docs/specs/runtime.md"),
    ).toBe(true);
  },
);

// Three worker runs and a queued suspicion approach the 5-second default under parallel load.
it(
  "keeps the stage closed while today's budget cannot pay for a pending no-change review",
  { timeout: 60_000 },
  async () => {
    const f = await setup(5);
    await history(f);
    await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
    const now = new Date(testNow());
    await f.cycle(now);
    expect((await listFreshnessCandidates(f.root))[0]!.state).toBe("generated");
    const spent = await readFreshnessCycleState(f.root);
    await writeFreshnessCycleState(f.root, {
      ...spent,
      budget: { ...spent.budget, day: now.toISOString().slice(0, 10), tokensUsed: 5_000_000 },
    });
    const events = f.eventsOf("document.freshness.cycle.completed").length;
    const calls = (await f.providerCalls()).length;
    // ADR-0580: no review can run, so the cycle neither observes again nor appends an event.
    expect(await f.cycle(now)).toEqual({ status: "unchanged" });
    expect(await f.cycle(now)).toEqual({ status: "unchanged" });
    expect(f.eventsOf("document.freshness.cycle.completed")).toHaveLength(events);
    // Once the budget can pay for the review, the stage reopens and the review runs at once.
    await writeFreshnessCycleState(f.root, {
      ...(await readFreshnessCycleState(f.root)),
      budget: { ...spent.budget, day: now.toISOString().slice(0, 10), tokensUsed: 0 },
    });
    expect(await f.cycle(now)).toMatchObject({ status: "completed" });
    expect((await f.providerCalls()).slice(calls).map((call) => call.task)).toEqual([
      "document_freshness_assessment_review",
    ]);
  },
);

it("records no cycle event for a review deferred without progress", async () => {
  const f = await setup(5);
  await history(f);
  await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
  await f.cycle();
  expect((await listFreshnessCandidates(f.root))[0]!.state).toBe("generated");
  const events = f.eventsOf("document.freshness.cycle.completed").length;
  const calls = (await f.providerCalls()).length;
  // ADR-0810: another repository's call still holds the host's foreground share, so while a
  // turn runs the review defers before any provider call; the stage stays open and retries.
  const share = await acquireKnowledgeProviderAdmission({
    repositoryRoot: `${f.root}-other`,
    provider: "claude",
    directory: f.admissionDirectory,
    liveWorkPending: async () => true,
  });
  const busy = () =>
    runDocumentFreshnessCycle({
      context: {
        storage: f.storage,
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        signal: new AbortController().signal,
        liveWorkPending: async () => true,
        now: () => new Date(testNow()),
      },
    });
  for (let attempt = 0; attempt < 2; attempt++)
    expect(await busy()).toMatchObject({
      status: "completed",
      deferred: "knowledge_foreground_yield",
    });
  // ADR-0580: a deferral that spent and settled nothing moves no event head.
  expect(f.eventsOf("document.freshness.cycle.completed")).toHaveLength(events);
  expect(await f.providerCalls()).toHaveLength(calls);
  await share!.release();
  await f.cycle();
  expect(f.eventsOf("document.freshness.cycle.completed")).toHaveLength(events + 1);
  expect((await f.providerCalls()).slice(calls).map((call) => call.task)).toEqual([
    "document_freshness_assessment_review",
  ]);
});

it("preserves reader-first activation and rejects applying changed evidence", async () => {
  const f = await setup();
  await history(f);
  await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
  await f.cycle();
  const deferred = await f.cycle();
  expect(deferred).toMatchObject({ deferred: "freshness_assessment_reader_transition_required" });
  expect(f.eventsOf("document.freshness.assessment.recorded")).toEqual([]);
  expect(await f.providerCalls()).toHaveLength(1);
  const finding = await history(f);
  const { witness } = await captureFreshnessDependencies({
    root: f.root,
    finding,
    evidence: [{ path: "src/runtime.ts", hash: sha256(await f.read("src/runtime.ts")) }],
  });
  expect(witness).not.toBeNull();
  expect(await freshnessDependenciesCurrent(f.root, witness!)).toBe(true);
  await f.write("src/runtime.ts", "export const alive = false;\n");
  expect(await freshnessDependenciesCurrent(f.root, witness!)).toBe(false);
});

it("keeps a witness current when a directory the document only links gains a file", async () => {
  const f = await setup();
  await f.write("docs/decisions/0001-first.md", "# First\n");
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    "docs/specs/runtime.md",
    "# Runtime\n\nThe runtime of `src/runtime.ts` stays alive.\n\nSee [decisions](../decisions/).\n",
  );
  await f.commit("document the runtime");
  await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
  await f.commit("add a counter");
  await f.queueSuspicion("docs/specs/runtime.md", "src/runtime.ts");
  const observed = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  if (observed.status !== "observed") throw new Error("Finding observation unavailable");
  const finding = observed.findings.find((item) => item.documentPath === "docs/specs/runtime.md")!;
  const captured = await captureFreshnessDependencies({ root: f.root, finding, evidence: [] });
  const witness = captured.witness!;
  expect(witness.directories).toEqual(["docs/decisions"]);

  await f.write("docs/decisions/0002-second.md", "# Second\n");
  expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);
  await f.commit("record a second decision");
  expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(true);

  await f.remove("docs/decisions");
  expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
  await f.commit("remove the decisions");
  expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
});

it("settles the staleness report of a document that links a directory until it is no directory", async () => {
  const f = await setup(5);
  const path = "docs/specs/runtime.md";
  await f.write("assets/one.txt", "1\n");
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    path,
    "# Runtime\n\nThe runtime of `src/runtime.ts` stays alive.\n\nSee [assets](../../assets/).\n",
  );
  await f.commit("document the runtime");
  await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 2;\n");
  await f.commit("add a counter");
  const stale = async () =>
    (await lintRepositoryKnowledge(f.root, { documentStaleness: "evaluate" })).issues.some(
      (issue) => issue.path === path && issue.code === "document_stale",
    );
  expect(await stale()).toBe(true);
  await f.queueSuspicion(path, "src/runtime.ts");
  await f.plan({ [path]: { operation: "no_change_needed" } });
  await f.cycle();
  await f.cycle();
  const [record] = await readDocumentFreshnessAssessments(f.root);
  expect(record?.assessment.dependency.directories).toEqual(["assets"]);
  expect(await stale()).toBe(false);

  await f.write("assets/two.txt", "2\n");
  await f.commit("add an asset");
  expect(await stale()).toBe(false);

  await f.remove("assets");
  await f.write("assets", "a file now\n");
  await f.commit("replace the directory with a file");
  expect(await stale()).toBe(true);
  expect(await freshnessDependenciesCurrent(f.root, record!.assessment.dependency)).toBe(false);
});

it("keeps the content of a directory that is itself a changed path in the witness", async () => {
  const f = await setup();
  const observed = await history(f, true);
  const finding = {
    ...observed,
    connectedPathChanges: observed.connectedPathChanges.map((change) => ({
      ...change,
      path: "src",
    })),
  };
  const captured = await captureFreshnessDependencies({ root: f.root, finding, evidence: [] });
  const witness = captured.witness!;
  expect(witness.directories).toBeUndefined();
  await f.write("src/other.ts", "export {};\n");
  await f.commit("add another source");
  expect(await freshnessDependenciesCurrent(f.root, witness)).toBe(false);
});

it("supersedes a legacy owner-authority candidate for regeneration and keeps an applied one", async () => {
  ownership.managed.add("docs/specs/runtime.md");
  const f = await setup();
  await f.write("src/.env", "KEY=1\n");
  await history(f);
  await f.plan({
    "docs/specs/runtime.md": {
      operation: "edit",
      hunks: [
        {
          before: "The runtime stays alive.",
          after: "The runtime stays alive with count 2.",
          evidencePaths: ["src/runtime.ts"],
        },
      ],
      crossCheck: "invalid",
    },
  });
  await f.cycle();
  const [base] = await listFreshnessCandidates(f.root);
  expect(base).toMatchObject({ state: "verified_pending_cross_check" });
  // Records written before ADR-0561 waited for the owner in `waiting_authority`.
  const { dependencyWitness: _witness, ...stripped } = base!;
  const legacy = { ...stripped, state: "waiting_authority" as const };
  await writeFreshnessCandidate(f.root, legacy);
  const context = {
    storage: f.storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => new Date(testNow()),
  };
  const [recovered] = await recoverFreshnessCandidates(context, [legacy]);
  expect(recovered).toMatchObject({
    state: "superseded",
    rejection: { reasonCode: "candidate_invalid" },
  });
  const applied = { ...legacy, state: "applied" as const, appliedHash: legacy.sourceHash };
  expect((await recoverFreshnessCandidates(context, [applied]))[0]!.state).toBe("applied");
  // A partial apply whose agreed remainder waited for the owner can never progress either.
  const partial = {
    ...stripped,
    candidateId: "kfresh_0000000000000000000000ff",
    state: "partially_applied" as const,
    crossCheck: "agreement" as const,
  };
  expect((await recoverFreshnessCandidates(context, [partial]))[0]).toMatchObject({
    state: "superseded",
    rejection: { reasonCode: "candidate_invalid" },
  });
  // ADR-1070: a review would send again what an earlier version read from a file now barred.
  for (const barred of [
    {
      ...base!,
      candidateId: "kfresh_0000000000000000000000ab",
      documentPath: "docs/specs/api-token.md",
    },
    {
      ...base!,
      candidateId: "kfresh_0000000000000000000000ac",
      dependencyWitness: {
        ..._witness!,
        objects: [
          ..._witness!.objects,
          { path: "src/.env", objectName: (await f.git(["rev-parse", "HEAD:src/.env"])).trim() },
        ],
        evidence: [..._witness!.evidence, { path: "src/.env", hash: sha256("KEY=1\n") }],
      },
    },
  ]) {
    await writeFreshnessCandidate(f.root, barred);
    expect((await recoverFreshnessCandidates(context, [barred]))[0]!.state).toBe("superseded");
  }
  // A held candidate whose cross-check is only unavailable is retried, not regenerated.
  expect((await recoverFreshnessCandidates(context, [base!]))[0]!.state).toBe(
    "verified_pending_cross_check",
  );
  expect(await f.providerCalls()).toHaveLength(2);
});

it("refuses Lervo's apply when the exact reviewed source changed without a document edit", async () => {
  ownership.managed.add("docs/specs/runtime.md");
  const f = await setup();
  await history(f);
  await f.plan({
    "docs/specs/runtime.md": {
      operation: "edit",
      hunks: [
        {
          before: "The runtime stays alive.",
          after: "The runtime stays alive with count 2.",
          evidencePaths: ["src/runtime.ts"],
        },
      ],
      // The cross-check stays unavailable, so the verified candidate is held before apply.
      crossCheck: "invalid",
    },
  });
  await f.cycle();
  const [candidate] = await listFreshnessCandidates(f.root);
  expect(candidate).toMatchObject({ state: "verified_pending_cross_check" });
  const before = await f.read(candidate!.documentPath);
  await f.write("src/runtime.ts", "export const alive = true;\nexport const count = 3;\n");
  await expect(
    applyVerifiedFreshness(
      { storage: f.storage, now: () => new Date(testNow()) },
      { ...candidate!, state: "verified", crossCheck: "agreement" },
    ),
  ).rejects.toMatchObject({ code: "source_changed" });
  expect(await f.read(candidate!.documentPath)).toBe(before);
  expect(f.eventsOf("document.freshness.candidate.applied")).toHaveLength(0);
});

it("retires record candidates, debt, and holds when change-time freshness activates (ADR-0716)", async () => {
  const f = await setup();
  await history(f);
  await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
  await f.cycle();
  const [living] = await listFreshnessCandidates(f.root);
  expect(living).toBeDefined();
  const suggested = {
    ...living!,
    candidateId: "kfresh_0000000000000000000000aa",
    findingDigest: `sha256:${"a".repeat(64)}`,
    documentPath: "docs/decisions/0001-a.md",
    state: "suggested" as const,
  };
  const rejected = {
    ...suggested,
    candidateId: "kfresh_0000000000000000000000bb",
    findingDigest: `sha256:${"b".repeat(64)}`,
    state: "rejected" as const,
    rejection: {
      reasonCode: "freshness_budget_exhausted" as const,
      rejectorKind: "budget" as const,
      contestedHunkIds: [],
    },
  };
  await writeFreshnessCandidate(f.root, suggested);
  await writeFreshnessCandidate(f.root, rejected);
  await writeFreshnessHold(f.root, {
    schemaVersion: 1,
    findingDigest: `sha256:${"e".repeat(64)}`,
    documentPath: "docs/decisions/0001-a.md",
    candidateId: suggested.candidateId,
    reason: "reverted",
    until: "2099-01-01T00:00:00.000Z",
  });
  const context = {
    storage: f.storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    now: () => new Date(testNow()),
  };
  const recovered = await recoverFreshnessCandidates(
    context,
    await listFreshnessCandidates(f.root),
  );
  for (const id of [suggested.candidateId, rejected.candidateId])
    expect(recovered.find((item) => item.candidateId === id)).toMatchObject({
      state: "superseded",
      rejection: { reasonCode: "document_kind_record", rejectorKind: "deterministic" },
    });
  expect(recovered.find((item) => item.candidateId === living!.candidateId)?.state).toBe(
    living!.state,
  );
  expect(await listFreshnessHolds(f.root)).toEqual([]);
  const debt = {
    findingDigest: rejected.findingDigest,
    documentPath: rejected.documentPath,
    candidateId: rejected.candidateId,
    reason: "budget_exceeded" as const,
    since: "2026-12-01T00:00:00.000Z",
    attempts: 1,
    retryAt: "2026-12-02T00:00:00.000Z",
  };
  const state = { ...(await readFreshnessCycleState(f.root)), debt: [debt] };
  expect(nextFreshnessDebt(state, [rejected], new Date(testNow()))).toEqual([debt]);
  expect(nextFreshnessDebt(state, recovered, new Date(testNow()))).toEqual([]);
});

it("reads findings from the suspicion queue only, and never for a record (ADR-0716)", async () => {
  const f = await setup();
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    "docs/specs/runtime.md",
    "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
  );
  await f.write(
    "docs/decisions/0001-a.md",
    "# ADR-0001: A\n\nStatus: `accepted`\n\nSee `src/runtime.ts`.\n",
  );
  await f.commit("document the runtime");
  await f.write("src/runtime.ts", "export const alive = false;\n");
  await f.commit("change the runtime");
  const before = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  expect(before.findings.map((item) => item.documentPath)).toEqual([]);
  await f.queueSuspicion("docs/decisions/0001-a.md", "src/runtime.ts");
  await f.queueSuspicion("docs/specs/runtime.md", "src/runtime.ts");
  const after = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  expect(after.queuedSuspicions).toBe(1);
  expect(after.findings).toMatchObject([
    {
      documentPath: "docs/specs/runtime.md",
      sources: ["document_suspect"],
      reasons: ["connected_path_changed"],
      suspicions: [{ reason: "path_changed", target: "path:src/runtime.ts", line: 3, via: null }],
      connectedPathChanges: [{ path: "src/runtime.ts", disposition: "modified" }],
    },
  ]);
});

it("settles a queued suspicion once the document is updated after the change (ADR-0716)", async () => {
  const f = await setup();
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    "docs/specs/runtime.md",
    "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
  );
  await f.commit("document the runtime");
  await f.write("src/runtime.ts", "export const alive = false;\n");
  await f.commit("change the runtime");
  await f.queueSuspicion("docs/specs/runtime.md", "src/runtime.ts");
  const open = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  expect(open.findings.map((item) => item.documentPath)).toEqual(["docs/specs/runtime.md"]);
  await f.write(
    "docs/specs/runtime.md",
    "# Runtime\n\nThe runtime is not alive. See `src/runtime.ts`.\n",
  );
  await f.commit("docs: refresh runtime");
  const updated = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  expect(updated.findings).toEqual([]);
});

it("finds the document a commit's path change makes suspect at the next cycle (ADR-0716 resident)", async () => {
  const f = await setup();
  await f.write("src/runtime.ts", "export const alive = true;\n");
  await f.write(
    "docs/specs/runtime.md",
    "# Runtime\n\nThe runtime stays alive. See `src/runtime.ts`.\n",
  );
  await f.commit("document the runtime");
  const first = await observeDocumentFreshnessFindings({
    repositoryRoot: f.root,
    now: new Date(testNow()),
  });
  expect(first.suspicionQueue?.resident).toEqual({ status: "initialized" });
  expect(first.findings).toEqual([]);
  await f.write("src/runtime.ts", "export const alive = false;\n");
  await f.commit("change the runtime");
  await f.plan({ "docs/specs/runtime.md": { operation: "no_change_needed" } });
  const cycle = await f.cycle();
  expect(cycle).toMatchObject({ status: "completed", findingCount: 1 });
  const [candidate] = await listFreshnessCandidates(f.root);
  expect(candidate).toMatchObject({ documentPath: "docs/specs/runtime.md" });
  // The queue's health reaches the cycle state and the status report, not only the store.
  const health = {
    resident: { status: "checked", suspicionSetIds: [expect.stringMatching(/^kfsus_/u)] },
    droppedSetCount: 0,
    droppedOpenSuspicionCount: 0,
    uncheckedCount: 0,
    lastUncheckedAt: null,
    residentUncheckedCount: 0,
    droppedUncheckedCount: 0,
    droppedResidentUncheckedCount: 0,
    answers: "read",
  };
  expect((await readFreshnessCycleState(f.root)).suspicionQueue).toEqual(health);
  expect(
    (await inspectDocumentFreshnessStatus(f.root, new Date(testNow()))).suspicionQueue,
  ).toEqual(health);
});
