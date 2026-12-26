import { readFile, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  canonicalJson,
  inspectConfiguredDocumentNormalization,
  processKnowledgeConvergence,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";
import { createConvergenceRuntimeHost } from "../src/host.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import { obligationParkedSources } from "../src/convergence-parking.js";
import { settledCanonicalDispositions } from "../src/canonical-disposition-ledger.js";
import { fixture } from "./fixture.js";
import {
  allEvents,
  canonicalSettlementEffects,
  casJson,
  integrationRef,
  providerRequests,
  rejectWhen,
  runParkingWorker,
  settleParking,
} from "./convergence-parking-fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it(
  "reuses a pre-ADR-0479 canonical rejection as the first attempt and parks the last batch to the end",
  { timeout: 300_000 },
  async () => {
    const f = await fixture(true, true);
    fixtures.push(f);
    const script = await readFile(f.executable, "utf8");
    const marker = "if(request.task==='independent_canonical_review')response={decision:'approve'";
    expect(script).toContain(marker);
    await writeFile(f.executable, script.replace(marker, marker.replace("'approve'", "'reject'")));
    const refBefore = integrationRef(f);
    // ADR-0871: an observed change, not normalization debt alone, makes the source an obligation.
    const target = resolve(f.root, "docs/specs/legacy.md");
    await writeFile(target, "# Legacy\n\nThe legacy contract stays local.\n");
    const targetBefore = await readFile(target, "utf8");
    // A pre-ADR-0479 owner stopped the whole obligation at its first rejected review.
    const context = {
      storage: f.storage,
      provider: "claude" as const,
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      signal: new AbortController().signal,
      liveWorkPending: async () => false,
      assertSourceExact: () => {},
      assertSourceCurrent: async () => {},
    };
    const host = createConvergenceRuntimeHost(context);
    let legacyRationale: string | undefined;
    let legacyDependency: string | undefined;
    for (let i = 0; i < 8; i++) {
      const status = await processKnowledgeConvergence({
        events: f.events,
        artifacts: f.artifacts,
        workerId: "legacy",
        writableEventSchemaVersion: 4,
        maximumStages: 1,
        host: {
          ...host,
          runStage: async (stage, state, assertLease) => {
            const result = await host.runStage(stage, state, assertLease);
            const receipt = result.input.receipts.find((item) => item.stage === stage);
            if (stage !== "canonical_review" || receipt === undefined) return result;
            const proof = JSON.parse(
              Buffer.from(
                await f.artifacts.get(`lervo-cas://sha256/${receipt.artifactHash.slice(7)}`),
              ).toString("utf8"),
            );
            if (proof.proof.status !== "review_rejected_for_bounded_retry") return result;
            legacyRationale = proof.proof.review.rationale;
            // The pre-ADR runtime settled this dependency without an evaluation contract.
            const dependency = await f.artifacts.put(
              canonicalJson({
                kind: "canonical_rejection",
                snapshotHash: state.snapshotHash,
                assessmentHash: proof.proof.assessmentHash,
                result: proof.proof.review,
              }),
            );
            legacyDependency = dependency.contentHash;
            return {
              state: "attention_required" as const,
              input: state,
              assignmentId: null,
              leaseGeneration: null,
              failureCode: "knowledge_semantic_review_rejected",
              dependencyHash: dependency.contentHash,
              nextStage: null,
            };
          },
        },
      });
      if (status.reason === "knowledge_semantic_review_rejected") break;
    }
    expect(
      f.events
        .list({ limit: 1000 })
        .some(
          (e) =>
            e.type === "repository.knowledge.stage.recorded" &&
            e.payload.stage === "canonical_review" &&
            e.payload.state === "attention_required",
        ),
    ).toBe(true);
    const reviews = async () =>
      (await providerRequests(f)).filter(
        (request) => request.task === "independent_canonical_review",
      );
    expect(await reviews()).toHaveLength(1);
    const settledReviews = async () =>
      Promise.all(
        f.events
          .list({ limit: 1000, types: ["repository.knowledge.stage.recorded"] })
          .filter((e) => e.payload.stage === "canonical_review" && e.payload.state === "current")
          .map((e) =>
            casJson<KnowledgeConvergenceInput>(f.artifacts, e.payload.resultArtifactHash),
          ),
      );
    // The upgraded worker requeues the stall once and judges the retained rejection again. The
    // parked source is the only and last canonical batch, a geometry the halving case never reaches.
    const parked = async () => {
      const latest = (await settledReviews()).at(-1);
      return latest === undefined
        ? []
        : obligationParkedSources(latest).map(({ stage, path, reason, attempts }) => ({
            stage,
            path,
            reason,
            attempts,
          }));
    };
    const run = () =>
      runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "rejection",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumStages: 1,
      });
    for (let i = 0; i < 8 && (await parked()).length === 0; i++) await run();
    expect(await parked()).toEqual([
      { stage: "canonical", path: "docs/specs/legacy.md", reason: "review_rejected", attempts: 2 },
    ]);
    // The receipt names the retained artifact, so the requeued review settled from it rather than
    // from a new or cached review; that retained rejection is the first of two bounded attempts.
    const proofs = await Promise.all(
      (await settledReviews()).map(
        async (input) =>
          (
            await casJson<{
              proof: { status: string; evidence?: { retainedArtifact?: { artifactHash: string } } };
            }>(
              f.artifacts,
              input.receipts.find((receipt) => receipt.stage === "canonical_review")!.artifactHash,
            )
          ).proof,
      ),
    );
    expect(
      proofs.map((proof) => [proof.status, proof.evidence?.retainedArtifact?.artifactHash ?? null]),
    ).toEqual([
      ["review_rejected_for_bounded_retry", legacyDependency],
      ["source_parked", null],
    ]);
    expect(await reviews()).toHaveLength(2);
    // One re-assessment carries the retained reviewer's rationale.
    expect(
      (await providerRequests(f))
        .filter((request) => request.task === "canonical_baseline_assessment")
        .flatMap((request) => request.untrustedSourceData!.independentReviewFeedback ?? []),
    ).toEqual([legacyRationale]);
    // The obligation runs to its final attention with only the parked source left.
    let result: Awaited<ReturnType<typeof run>> | undefined;
    for (let i = 0; i < 32; i++) {
      result = await run();
      if (result.status === "processed" && result.convergence.state === "attention_required") break;
    }
    expect(result).toMatchObject({
      status: "processed",
      convergence: {
        state: "attention_required",
        reason: "knowledge_sources_parked",
        lastVerifiedCurrency: null,
      },
    });
    expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual({
      count: 1,
      sources: [
        {
          stage: "canonical",
          path: "docs/specs/legacy.md",
          reason: "review_rejected",
          attempts: 2,
        },
      ],
    });
    // Parking the last canonical batch still normalizes the rest before the final attention.
    expect(
      (await providerRequests(f)).some((request) =>
        request.envelope?.documents.some((document) => document.path === "docs/specs/runtime.md"),
      ),
    ).toBe(true);
    expect(
      (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
    ).toEqual([]);
    expect(await readFile(target, "utf8")).toBe(targetBefore);
    expect(integrationRef(f)).toBe(refBefore);
    expect(canonicalSettlementEffects(f.events)).toEqual({ canonicalize: false, current: false });
    const head = f.events.latest()!.eventHash;
    const log = await readFile(f.log, "utf8");
    await run();
    expect(f.events.latest()!.eventHash).toBe(head);
    expect(await readFile(f.log, "utf8")).toBe(log);
  },
);

it("isolates one rejected canonical source by halving its workset and integrates the rest", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  for (const name of ["a", "b", "c", "d"])
    await writeFile(
      resolve(f.root, `docs/specs/${name}.md`),
      `# ${name.toUpperCase()}\n\nThe ${name} contract stays local.\n`,
    );
  await rejectWhen(f, "false", "data.sources.some(source=>source.path==='docs/specs/b.md')");
  const refBefore = integrationRef(f);
  const runtime = resolve(f.root, "docs/specs/runtime.md");
  const runtimeBefore = await readFile(runtime, "utf8");
  expect(await settleParking(f, 48)).toMatchObject({
    status: "processed",
    convergence: {
      state: "attention_required",
      reason: "knowledge_sources_parked",
      lastVerifiedCurrency: null,
    },
  });
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual({
    count: 1,
    sources: [
      { stage: "canonical", path: "docs/specs/b.md", reason: "review_rejected", attempts: 2 },
    ],
  });
  const reviewed = (await providerRequests(f))
    .filter((request) => request.task === "independent_canonical_review")
    .map((request) =>
      (request.untrustedSourceData!.sources as { path: string }[]).map((source) => source.path),
    );
  // Reviews containing b.md shrink until b.md alone is judged, then it is parked.
  const withB = reviewed.filter((paths) => paths.includes("docs/specs/b.md"));
  expect(withB.at(-1)).toEqual(["docs/specs/b.md"]);
  expect(withB.map((paths) => paths.length)).toEqual(
    withB.map((paths) => paths.length).toSorted((left, right) => right - left),
  );
  expect(reviewed.flat()).toEqual(expect.arrayContaining(["docs/specs/a.md", "docs/specs/c.md"]));
  // Each rejected workset is reviewed twice around one re-assessment that carries the reviewer's
  // rationale; no other assessment receives feedback.
  const worksets = [...new Set(withB.map((paths) => paths.join(",")))];
  expect(withB.map((paths) => paths.join(","))).toEqual(
    worksets.flatMap((paths) => [paths, paths]),
  );
  // Each isolation halves the rejected workset.
  expect(worksets).toEqual([
    "docs/specs/a.md,docs/specs/b.md,docs/specs/c.md,docs/specs/d.md",
    "docs/specs/a.md,docs/specs/b.md",
    "docs/specs/b.md",
  ]);
  expect(
    (await providerRequests(f))
      .filter((request) => request.task === "canonical_baseline_assessment")
      .flatMap((request) => request.untrustedSourceData!.independentReviewFeedback ?? []),
  ).toEqual(
    worksets.map(
      () =>
        "The workset claims coverage for docs/specs/b.md that no exact canonical quotation supports.",
    ),
  );
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
  expect((await providerRequests(f)).some((request) => request.envelope)).toBe(true);
  // The approved siblings are integrated; the parked source settles nothing canonical.
  const events = allEvents(f.events);
  const integration = events.find(
    (event) =>
      event.type === "repository.knowledge.stage.recorded" &&
      event.payload.stage === "canonical_integration" &&
      event.payload.state === "current",
  );
  const integratedInput = await casJson<{ baseline: { projectId: string; policyHash: string } }>(
    f.artifacts,
    integration!.payload.inputArtifactHash,
  );
  const reviewedSources = new Map(
    (await providerRequests(f))
      .filter((request) => request.task === "independent_canonical_review")
      .flatMap(
        (request) =>
          request.untrustedSourceData!.sources as { path: string; contentHash: string }[],
      )
      .map((source) => [source.path, source.contentHash]),
  );
  const settled = await settledCanonicalDispositions({
    repositoryRoot: f.root,
    events: f.events,
    artifacts: f.artifacts,
    projectId: integratedInput.baseline.projectId,
    policyHash: integratedInput.baseline.policyHash,
    sources: ["a", "b", "c"].map((name) => ({
      path: `docs/specs/${name}.md`,
      contentHash: reviewedSources.get(`docs/specs/${name}.md`)!,
    })),
  });
  expect(settled.map((item) => item.path)).toEqual(["docs/specs/a.md", "docs/specs/c.md"]);
  expect(await readFile(runtime, "utf8")).toBe(runtimeBefore);
  expect(integrationRef(f)).toBe(refBefore);
  expect(canonicalSettlementEffects(f.events)).toEqual({ canonicalize: false, current: false });
  // A restart after parking appends nothing and asks the provider nothing.
  const head = f.events.latest()!.eventHash;
  const log = await readFile(f.log, "utf8");
  await runParkingWorker(f);
  expect(f.events.latest()!.eventHash).toBe(head);
  expect(await readFile(f.log, "utf8")).toBe(log);
}, 300_000);

it(
  "integrates an approved batch and judges its needs_review source alone before parking it",
  { timeout: 300_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    for (const name of ["a", "b", "c"])
      await writeFile(
        resolve(f.root, `docs/specs/${name}.md`),
        `# ${name.toUpperCase()}\n\nThe ${name} contract stays local.\n`,
      );
    // ADR-0858: the generator cannot decide b.md, and the reviewer approves the batch.
    const script = await readFile(f.executable, "utf8");
    const assessment = "disposition:'no_change',rationale:'This exact source preserves";
    expect(script).toContain(assessment);
    await writeFile(
      f.executable,
      script.replace(
        assessment,
        assessment.replace(
          "'no_change'",
          "(source.path==='docs/specs/b.md'?'needs_review':'no_change')",
        ),
      ),
    );
    expect(await settleParking(f, 48)).toMatchObject({
      status: "processed",
      convergence: { state: "attention_required", reason: "knowledge_sources_parked" },
    });
    expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual({
      count: 1,
      sources: [
        { stage: "canonical", path: "docs/specs/b.md", reason: "review_rejected", attempts: 2 },
      ],
    });
    // The approved batch is reviewed once; b.md alone is reviewed twice around one feedback
    // re-assessment, and no workset is halved.
    const reviewed = (await providerRequests(f))
      .filter((request) => request.task === "independent_canonical_review")
      .map((request) =>
        (request.untrustedSourceData!.sources as { path: string }[])
          .map((source) => source.path)
          .join(","),
      );
    expect(reviewed).toEqual([
      "docs/specs/a.md,docs/specs/b.md,docs/specs/c.md",
      "docs/specs/b.md",
      "docs/specs/b.md",
    ]);
    const integration = allEvents(f.events).find(
      (event) =>
        event.type === "repository.knowledge.stage.recorded" &&
        event.payload.stage === "canonical_integration" &&
        event.payload.state === "current",
    );
    const integrated = await casJson<KnowledgeConvergenceInput>(
      f.artifacts,
      integration!.payload.resultArtifactHash,
    );
    // The integration settles the decided sources and holds b.md at the cursor.
    expect(
      (integrated.stageData.canonicalCoverage as { path: string }[]).map((item) => item.path),
    ).toEqual(["docs/specs/a.md", "docs/specs/c.md"]);
    expect(integrated.stageData.canonicalOffset).toBe(1);
    expect(integrated.stageData.canonicalHeldSources).toEqual([
      { path: "docs/specs/b.md", contentHash: expect.stringMatching(/^sha256:/u) },
    ]);
    const settled = await settledCanonicalDispositions({
      repositoryRoot: f.root,
      events: f.events,
      artifacts: f.artifacts,
      projectId: integrated.baseline.projectId,
      policyHash: integrated.baseline.policyHash,
      sources: integrated.baseline.sources.filter((source) =>
        ["a", "b", "c"].some((name) => source.path === `docs/specs/${name}.md`),
      ),
    });
    expect(settled.map((item) => item.path)).toEqual(["docs/specs/a.md", "docs/specs/c.md"]);
  },
);

// The rejecting reviewer is covered by the halving case above.
it(
  "regenerates an undecided canonical assessment once before parking it as Lervo debt",
  { timeout: 180_000 },
  async () => {
    const f = await fixture(true, false);
    fixtures.push(f);
    const policyPath = resolve(f.root, ".lervo/knowledge/policy.yaml");
    const policy = JSON.parse(await readFile(policyPath, "utf8"));
    policy.normalization.exclude.push("docs/specs/runtime.md");
    await writeFile(policyPath, JSON.stringify(policy));
    const readme = resolve(f.root, "README.md");
    await writeFile(readme, `${await readFile(readme, "utf8")}\nThe runtime starts locally.\n`);
    const script = await readFile(f.executable, "utf8");
    const marker = "if(request.task==='independent_canonical_review')response={decision:'approve'";
    expect(script).toContain(marker);
    // ADR-0561: a generator that cannot decide (`needs_review`) regenerates once like a rejection
    // and then parks as Lervo debt, never at once as an owner decision.
    const assessment = "disposition:'no_change',rationale:'This exact source preserves";
    expect(script).toContain(assessment);
    await writeFile(
      f.executable,
      script.replace(assessment, assessment.replace("'no_change'", "'needs_review'")),
    );
    let result: Awaited<ReturnType<typeof runAutonomousKnowledgeWorker>> | undefined;
    for (let i = 0; i < 48; i++) {
      result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "bounded-review-retry",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        maximumStages: 1,
      });
      if (result.status === "processed" && result.convergence.state === "attention_required") break;
    }
    expect(result).toMatchObject({
      status: "processed",
      convergence: { state: "attention_required", reason: "knowledge_sources_parked" },
    });
    const calls = (await readFile(f.log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(calls.filter((c) => c.request.task === "independent_canonical_review")).toHaveLength(2);
    expect(
      calls.filter(
        (c) =>
          c.request.task === "canonical_baseline_assessment" &&
          typeof c.request.untrustedSourceData.independentReviewFeedback === "string",
      ),
    ).toHaveLength(1);
    const status = await inspectAutonomousKnowledgeStatus(f.storage);
    expect(status.parked?.sources).toEqual([
      expect.objectContaining({ path: "README.md", reason: "review_rejected" }),
    ]);
  },
);
