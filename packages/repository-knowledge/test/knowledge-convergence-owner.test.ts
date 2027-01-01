import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, expect, it } from "vitest";
import { knowledgeConvergenceStages } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";

import { SQLiteEventStore } from "../../event-store-sqlite/src/index.js";
import { canonicalJson, sha256 } from "../src/integrity.js";
import { discoverKnowledgeConvergenceObligation } from "../src/knowledge-convergence-discovery.js";
import { processKnowledgeConvergence } from "../src/knowledge-convergence-owner.js";
import { replayKnowledgeConvergence } from "../src/knowledge-convergence-replay.js";
import {
  KNOWLEDGE_CONVERGENCE_DESTINATION,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceInput,
} from "../src/knowledge-convergence-contract.js";

/** SQLite's result code for a lock another connection holds. */
const SQLITE_BUSY = 5;

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-convergence-"));
  roots.push(root);
  const projectId = "prj_0123456789abcdef";
  const events = await SQLiteEventStore.open({
    path: resolve(root, "events.sqlite"),
    projectId,
    writableEventSchemaVersion: 4,
  });
  const cas = new Map<string, Uint8Array>();
  const artifacts: ArtifactStore = {
    put: async (content) => {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      const contentHash = sha256(bytes);
      const uri = `lervo-cas://sha256/${contentHash.slice(7)}`;
      const created = !cas.has(uri);
      cas.set(uri, bytes);
      return { uri, contentHash, byteCount: bytes.byteLength, created };
    },
    putStream: async () => {
      throw new Error("unused");
    },
    has: async (uri) => cas.has(uri),
    get: async (uri) => cas.get(uri)!,
  };
  let current = false;
  let snapshotHash = sha256("source");
  // A stage named here commits: it moves the repository and its own input to new bytes.
  let commitAt: string | null = null;
  const calls: string[] = [];
  const baseline = (): KnowledgeConvergenceBaseline => ({
    schemaVersion: 1,
    projectId,
    sourceSnapshotId: "ksnap_fixture",
    sourceSnapshotHash: snapshotHash,
    policyHash: sha256("policy"),
    debtDigest: sha256(current ? "none" : "old debt"),
    delegationHash: sha256("delegation"),
    debtCounts: {
      canonicalization: current ? 0 : 1,
      normalization: current ? 0 : 1,
      lifecycle: current ? 0 : 1,
      historical: 0,
    },
    sources: [{ path: "docs/specs/old.md", contentHash: snapshotHash, kind: "text" }],
    normalizationPaths: current ? [] : ["docs/specs/old.md"],
    historicalEvents: [],
  });
  const host: KnowledgeConvergenceHost = {
    discover: async () => baseline(),
    assertCurrent: async (input) => {
      if (input.snapshotHash !== snapshotHash)
        throw Object.assign(new Error("drift"), { code: "source_bytes_changed" });
    },
    assertSettlement: (input) => {
      if (input.snapshotHash !== snapshotHash)
        throw Object.assign(new Error("drift"), { code: "source_bytes_changed" });
    },
    assertSettlementAuthority: () => undefined,
    dependencyCurrent: async () => true,
    runStage: async (stage, input, assertLease) => {
      assertLease();
      calls.push(stage);
      const index = knowledgeConvergenceStages.indexOf(stage);
      // A committing stage reads its input bytes and leaves the committed bytes behind; its proof
      // must name both, as a real stage receipt does.
      if (stage === commitAt) {
        commitAt = null;
        snapshotHash = sha256("committed");
      }
      const proof = await artifacts.put(
        canonicalJson({
          schemaVersion: 1,
          obligationId: input.obligationId,
          stage,
          sourceSnapshotHash: input.snapshotHash,
          resultSnapshotHash: snapshotHash,
          policyHash: input.baseline.policyHash,
          delegationHash: input.baseline.delegationHash,
        }),
      );
      const state: KnowledgeConvergenceInput = {
        ...input,
        snapshotHash,
        receipts: [...input.receipts, { stage, artifactHash: proof.contentHash, snapshotHash }],
      };
      if (stage === "lifecycle_verification") current = true;
      return {
        state: "current",
        input: state,
        assignmentId: "asn_0123456789abcdef01234567",
        leaseGeneration: sha256("lease"),
        failureCode: null,
        dependencyHash: null,
        nextStage: knowledgeConvergenceStages[index + 1] ?? null,
        ...(current ? { knowledgeSnapshotHash: snapshotHash } : {}),
      };
    },
  };
  const cycle = (maximumStages = 1, version = 4, now = () => new Date()) =>
    processKnowledgeConvergence({
      events,
      artifacts,
      host,
      workerId: "worker",
      writableEventSchemaVersion: version,
      maximumStages,
      now,
    });
  return {
    events,
    artifacts,
    host,
    calls,
    cycle,
    drift: (source = "new source") => {
      snapshotHash = sha256(source);
    },
    commitAt: (stage: string) => {
      commitAt = stage;
    },
    // A supersession or publication sync resets the obligation's own commit.
    revert: () => {
      snapshotHash = sha256("source");
    },
    current: () => current,
  };
}

it("discovers preexisting idle debt, resumes every durable stage, and performs no work after verified completion", async () => {
  const f = await fixture();
  try {
    for (let stage = 0; stage < 7; stage++) await f.cycle();
    expect(f.calls).toEqual([...knowledgeConvergenceStages]);
    const finished = await f.cycle();
    expect(finished).toMatchObject({
      outstanding: 0,
      state: "idle",
      lastVerifiedCurrency: { snapshotHash: sha256("source") },
    });
    expect(f.calls).toHaveLength(7);
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(0);
    expect(f.events.verifyIntegrity().valid).toBe(true);
    f.events.purgeAcknowledged({ before: new Date(Date.now() + 1_000).toISOString(), limit: 100 });
    await f.cycle();
    expect(f.calls).toHaveLength(7);
  } finally {
    f.events.close();
  }
});

it("retains a stage lease across a 31-minute repository verification", async () => {
  const f = await fixture();
  let clock = Date.parse("2026-09-28T10:00:00.000Z");
  const runStage = f.host.runStage;
  f.host.runStage = async (...args) => {
    clock += 31 * 60_000;
    return runStage(...args);
  };
  try {
    await f.cycle(1, 4, () => new Date(clock));
    expect(f.calls).toEqual(["assessment"]);
    expect(
      f.events
        .list({ limit: 100 })
        .some(
          (event) =>
            event.type === "repository.knowledge.stage.recorded" &&
            event.payload.state === "current",
        ),
    ).toBe(true);
  } finally {
    f.events.close();
  }
});

/** Whether another process could write to the fixture's store now, asked without waiting. */
function anotherWriterGetsIn(): boolean {
  const other = new DatabaseSync(resolve(roots.at(-1)!, "events.sqlite"));
  try {
    other.exec("BEGIN IMMEDIATE; ROLLBACK;");
    return true;
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error;
    return false;
  } finally {
    other.close();
  }
}

it("compares the repository's bytes before it takes the write lock, and the authority under it", async () => {
  const f = await fixture();
  const compared: boolean[] = [];
  const authorized: boolean[] = [];
  f.host.assertSettlement = () => void compared.push(anotherWriterGetsIn());
  f.host.assertSettlementAuthority = () => void authorized.push(anotherWriterGetsIn());
  try {
    await f.cycle();
    // The obligation's opening, and the settlement of its first stage.
    expect(compared).toEqual([true, true]);
    expect(authorized).toEqual([false, false]);
  } finally {
    f.events.close();
  }
});

it("settles nothing when the lease ends while the repository's bytes are compared", async () => {
  const f = await fixture();
  let clock = Date.parse("2026-12-26T04:45:00.000Z");
  const compare = f.host.assertSettlement;
  f.host.assertSettlement = (input) => {
    compare(input);
    if (f.calls.length > 0) clock += 61 * 60_000;
  };
  try {
    await expect(f.cycle(1, 4, () => new Date(clock))).rejects.toThrow(
      "job lease generation is no longer current",
    );
    expect(f.calls).toEqual(["assessment"]);
    expect(f.events.list({ limit: 100 }).map((event) => event.type)).toEqual([
      "repository.knowledge.baseline.requested",
    ]);
  } finally {
    f.events.close();
  }
});

it("settles nothing when the authority no longer stands under the write lock", async () => {
  const f = await fixture();
  f.host.assertSettlementAuthority = () => {
    if (f.calls.length > 0)
      throw Object.assign(new Error("revoked"), { code: "knowledge_authority_unavailable" });
  };
  try {
    await expect(f.cycle()).rejects.toThrow("revoked");
    expect(f.events.list({ limit: 100 }).map((event) => event.type)).toEqual([
      "repository.knowledge.baseline.requested",
    ]);
  } finally {
    f.events.close();
  }
});

it("requires reader activation before creating new events or invoking stages", async () => {
  const f = await fixture();
  try {
    expect(await f.cycle(8, 3)).toMatchObject({ transport: "reader_transition_required" });
    expect(f.events.latest()).toBeNull();
    expect(f.calls).toEqual([]);
  } finally {
    f.events.close();
  }
});

it("reschedules a busy materialization without recording a failed stage", async () => {
  const f = await fixture();
  f.host.runStage = async () => {
    throw Object.assign(new Error("live reader active"), {
      code: "knowledge_materialization_busy",
    });
  };
  try {
    const status = await f.cycle(1, 4, () => new Date("2026-09-29T10:00:00.000Z"));
    expect(status).toMatchObject({
      state: "retry_scheduled",
      outstanding: 1,
      retry: { attemptCount: 1, attemptLimit: 16, nextAttemptAt: "2026-09-29T10:01:00.000Z" },
    });
    expect(
      f.events
        .list({ limit: 100 })
        .filter((event) => event.type === "repository.knowledge.stage.recorded"),
    ).toEqual([]);
  } finally {
    f.events.close();
  }
});

it("escalates a repeated untyped stage failure from a visible retry schedule to attention", async () => {
  const f = await fixture();
  let clock = Date.parse("2026-10-06T01:49:56.096Z");
  const evidence = sha256("private stage failure");
  f.host.runStage = async () => {
    // The shape of a failed `git rev-parse` for an integration ref that this host never created.
    throw Object.assign(new Error("Command failed: git rev-parse"), {
      code: 128,
      dependencyHash: evidence,
    });
  };
  const cycle = () => f.cycle(1, 4, () => new Date(clock));
  try {
    expect(await cycle()).toMatchObject({
      state: "retry_scheduled",
      reason: "knowledge_stage_failure_unclassified",
      retry: { attemptCount: 1, attemptLimit: 4, nextAttemptAt: "2026-10-06T01:50:56.096Z" },
    });
    clock += 30_000;
    expect(await cycle()).toMatchObject({ retry: { attemptCount: 1 } });
    clock += 60_000;
    expect(await cycle()).toMatchObject({ retry: { attemptCount: 2 } });
    clock += 120_000;
    expect(await cycle()).toMatchObject({ retry: { attemptCount: 3 } });
    clock += 240_000;
    const settled = await cycle();
    expect(settled).toMatchObject({
      state: "attention_required",
      reason: "knowledge_stage_failure_unclassified",
      outstanding: 1,
    });
    expect(settled.retry).toBeUndefined();
    const stage = f.events
      .list({ limit: 100 })
      .findLast((event) => event.type === "repository.knowledge.stage.recorded")!;
    expect(stage.payload).toMatchObject({
      state: "attention_required",
      failureCode: "knowledge_stage_failure_unclassified",
    });
    const dependency = JSON.parse(
      Buffer.from(
        await f.artifacts.get(
          `lervo-cas://sha256/${(stage.payload.dependencyHash as string).slice(7)}`,
        ),
      ).toString("utf8"),
    );
    expect(dependency).toMatchObject({
      code: "knowledge_stage_failure_unclassified",
      evidenceHash: evidence,
      reevaluateAt: new Date(clock + 6 * 60 * 60_000).toISOString(),
    });
  } finally {
    f.events.close();
  }
});

it("retries a host-environment verification failure, then settles it with a reevaluation time", async () => {
  const f = await fixture();
  let clock = Date.parse("2026-11-24T01:00:00.000Z");
  const evidence = sha256("verification result");
  f.host.runStage = async () => {
    throw Object.assign(new Error("verification"), {
      code: "knowledge_verification_environment_failed",
      dependencyHash: evidence,
    });
  };
  const cycle = () => f.cycle(1, 4, () => new Date(clock));
  try {
    expect(await cycle()).toMatchObject({
      state: "retry_scheduled",
      reason: "knowledge_verification_environment_failed",
      retry: { attemptCount: 1, attemptLimit: 4, nextAttemptAt: "2026-11-24T01:01:00.000Z" },
    });
    for (const [delay, attemptCount] of [
      [60_000, 2],
      [120_000, 3],
    ] as const) {
      clock += delay;
      expect(await cycle()).toMatchObject({ retry: { attemptCount } });
    }
    clock += 240_000;
    expect(await cycle()).toMatchObject({
      state: "attention_required",
      reason: "knowledge_verification_environment_failed",
    });
    const stage = f.events
      .list({ limit: 100 })
      .findLast((event) => event.type === "repository.knowledge.stage.recorded")!;
    const dependency = JSON.parse(
      Buffer.from(
        await f.artifacts.get(
          `lervo-cas://sha256/${(stage.payload.dependencyHash as string).slice(7)}`,
        ),
      ).toString("utf8"),
    );
    expect(dependency).toMatchObject({
      code: "knowledge_verification_environment_failed",
      evidenceHash: evidence,
      reevaluateAt: new Date(clock + 6 * 60 * 60_000).toISOString(),
    });
    expect(dependency.cause).toBeUndefined();
  } finally {
    f.events.close();
  }
});

it("settles a verification timeout at once with a reevaluation time", async () => {
  const f = await fixture();
  const clock = Date.parse("2026-11-24T01:00:00.000Z");
  f.host.runStage = async () => {
    throw Object.assign(new Error("verification"), {
      code: "knowledge_verification_timed_out",
      dependencyHash: sha256("verification result"),
    });
  };
  try {
    const settled = await f.cycle(1, 4, () => new Date(clock));
    expect(settled).toMatchObject({
      state: "attention_required",
      reason: "knowledge_verification_timed_out",
    });
    expect(settled.retry).toBeUndefined();
    const stage = f.events
      .list({ limit: 100 })
      .findLast((event) => event.type === "repository.knowledge.stage.recorded")!;
    expect(
      JSON.parse(
        Buffer.from(
          await f.artifacts.get(
            `lervo-cas://sha256/${(stage.payload.dependencyHash as string).slice(7)}`,
          ),
        ).toString("utf8"),
      ),
    ).toMatchObject({
      code: "knowledge_verification_timed_out",
      reevaluateAt: new Date(clock + 6 * 60 * 60_000).toISOString(),
    });
  } finally {
    f.events.close();
  }
});

it("stores an owned dependency without busy retrying when write authority is unavailable", async () => {
  const f = await fixture();
  f.host.runStage = async (_stage, input) => ({
    state: "waiting_authority",
    input,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: "knowledge_authority_unavailable",
    dependencyHash: sha256("authority"),
    nextStage: null,
  });
  try {
    expect(await f.cycle()).toMatchObject({
      state: "waiting_authority",
      outstanding: 1,
      reason: "knowledge_authority_unavailable",
    });
    const head = f.events.latest()!.eventHash;
    await f.cycle();
    expect(f.events.latest()!.eventHash).toBe(head);
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(0);
  } finally {
    f.events.close();
  }
});

it.each([
  ["knowledge_semantic_review_invalid", "attention_required"],
  ["knowledge_effect_uncertain", "recovery_required"],
] as const)("settles a stage that throws %s as %s without rerunning it", async (code, state) => {
  const f = await fixture();
  const evidence = sha256(`${code} observation`);
  let runs = 0;
  f.host.runStage = async () => {
    runs++;
    throw Object.assign(new Error(code), { code, dependencyHash: evidence });
  };
  try {
    expect(await f.cycle()).toMatchObject({ state, reason: code, outstanding: 1 });
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(0);
    const stage = f.events
      .list({ limit: 100 })
      .findLast((event) => event.type === "repository.knowledge.stage.recorded")!;
    expect(stage.payload).toMatchObject({ stage: "assessment", state, failureCode: code });
    const head = f.events.latest()!.eventHash;
    await f.cycle();
    expect(runs).toBe(1);
    expect(f.events.latest()!.eventHash).toBe(head);
  } finally {
    f.events.close();
  }
});

it("rejects lifecycle success with missing canonical or normalization stage receipts", async () => {
  const f = await fixture();
  f.host.runStage = async (_stage, input) => ({
    state: "current",
    input,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: null,
    dependencyHash: null,
    nextStage: null,
    knowledgeSnapshotHash: sha256("source"),
  });
  try {
    await expect(f.cycle()).rejects.toThrow("every stage");
    expect(
      f.events
        .list({ limit: 100 })
        .some((event) => event.type === "repository.knowledge.convergence.recorded"),
    ).toBe(false);
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(1);
  } finally {
    f.events.close();
  }
});

it("links a changed baseline to a successor and never dispatches its old continuation", async () => {
  const f = await fixture();
  try {
    await f.cycle();
    f.drift();
    await f.cycle(2);
    const superseded = f.events
      .list({ limit: 100 })
      .find(
        (event) =>
          event.type === "repository.knowledge.convergence.recorded" &&
          event.payload.terminalState === "superseded",
      );
    expect(superseded?.payload.successorId).toMatch(/^kconv_/u);
    // The old continuation is cleared, and both stages of the turn go to the successor.
    expect(f.calls).toEqual(["assessment", "assessment", "canonical_review"]);
  } finally {
    f.events.close();
  }
});

it("runs the newest obligation's stage in one yielding turn behind settled deliveries (ADR-0893)", async () => {
  const f = await fixture();
  const cycle = (stageAdmitted: boolean, maximumStages = 1) =>
    processKnowledgeConvergence({
      events: f.events,
      artifacts: f.artifacts,
      host: f.host,
      workerId: "worker",
      writableEventSchemaVersion: 4,
      maximumStages,
      shouldYield: () => true,
      stageAdmitted: () => stageAdmitted,
    });
  try {
    for (const source of ["first", "second", "third", "fourth"]) {
      f.drift(source);
      await cycle(false);
    }
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(4);
    expect(await cycle(true)).toMatchObject({ activeStage: "canonical_review" });
    expect(f.calls).toEqual(["assessment"]);
    // Only the next stage of the newest obligation is left.
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(1);
  } finally {
    f.events.close();
  }
});

/** One cycle of at most eight stages under the given turn conditions. */
function turnOf(
  f: Awaited<ReturnType<typeof fixture>>,
  conditions: Pick<
    Parameters<typeof processKnowledgeConvergence>[0],
    "shouldStop" | "shouldYield" | "stageAdmitted"
  >,
) {
  return processKnowledgeConvergence({
    events: f.events,
    artifacts: f.artifacts,
    host: f.host,
    workerId: "worker",
    writableEventSchemaVersion: 4,
    maximumStages: 8,
    ...conditions,
  });
}

it("finishes its round of stages while another repository waits, and gives way before the next (ADR-0901)", async () => {
  const f = await fixture();
  try {
    // One more batch is left after the first is applied, so a second round would follow.
    const runStage = f.host.runStage;
    let batches = 2;
    f.host.runStage = async (stage, input, assertLease) => {
      const result = await runStage(stage, input, assertLease);
      return stage === "normalization_apply" && --batches > 0
        ? { ...result, nextStage: "normalization_generation" }
        : result;
    };
    const round = knowledgeConvergenceStages.slice(0, 6);
    expect(await turnOf(f, { shouldYield: () => true })).toMatchObject({
      activeStage: "normalization_generation",
      state: "queued",
    });
    expect(f.calls).toEqual(round);
  } finally {
    f.events.close();
  }
});

/** Assessment first makes the repository ready for itself, as an applied layout plan does. */
function readiesFirst(f: Awaited<ReturnType<typeof fixture>>) {
  const runStage = f.host.runStage;
  let ready = false;
  f.host.runStage = async (stage, input, assertLease) => {
    // A stage that runs again replaces its receipt.
    const receipts = input.receipts.filter((receipt) => receipt.stage !== stage);
    const result = await runStage(stage, { ...input, receipts }, assertLease);
    if (ready || stage !== "assessment") return result;
    ready = true;
    return { ...result, nextStage: "assessment", madeReady: true };
  };
}

it("assesses in the turn that made the repository ready, while another repository waits (ADR-1213)", async () => {
  const f = await fixture();
  try {
    readiesFirst(f);
    await turnOf(f, { shouldYield: () => true });
    expect(f.calls).toEqual(["assessment", ...knowledgeConvergenceStages]);
  } finally {
    f.events.close();
  }
});

it("still stops for an upgrade after it made the repository ready (ADR-1213)", async () => {
  const f = await fixture();
  try {
    readiesFirst(f);
    await turnOf(f, { shouldStop: () => f.calls.length > 0 });
    expect(f.calls).toEqual(["assessment"]);
  } finally {
    f.events.close();
  }
});

it("gives way before a second stage while two obligations are queued (ADR-0901)", async () => {
  const f = await fixture();
  // Two processes that each read the history before the other wrote leave both obligations open.
  const openUnseen = (at: string) =>
    discoverKnowledgeConvergenceObligation(f, new Date(at), () => []);
  try {
    await openUnseen("2026-01-01T00:00:00.000Z");
    f.drift();
    await openUnseen("2026-01-01T00:00:01.000Z");
    f.revert();
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(2);
    await turnOf(f, { shouldYield: () => true });
    expect(f.calls).toEqual(["assessment"]);
    // Both still have a stage queued, so the next one was unknown rather than absent.
    expect(f.events.outstandingCount(KNOWLEDGE_CONVERGENCE_DESTINATION)).toBe(2);
  } finally {
    f.events.close();
  }
});

it("stops between any two stages for an upgrade, inside a round too (ADR-0901)", async () => {
  const f = await fixture();
  try {
    await turnOf(f, { shouldStop: () => f.calls.length > 1 });
    expect(f.calls).toEqual(["assessment", "canonical_review"]);
  } finally {
    f.events.close();
  }
});

it("tells the turn which stage it asks to admit (ADR-0901)", async () => {
  const f = await fixture();
  try {
    const asked: (string | null)[] = [];
    await turnOf(f, {
      stageAdmitted: (stage) => {
        asked.push(stage);
        return stage !== "normalization_review";
      },
    });
    expect(asked).toEqual(knowledgeConvergenceStages.slice(0, 5));
    expect(f.calls).toEqual(knowledgeConvergenceStages.slice(0, 4));
  } finally {
    f.events.close();
  }
});

it("opens a successor with the stage data its host carries from the superseded obligation (ADR-0847)", async () => {
  const f = await fixture();
  try {
    const runStage = f.host.runStage;
    f.host.runStage = async (stage, input, assertLease) => {
      const result = await runStage(stage, input, assertLease);
      return {
        ...result,
        input: { ...result.input, stageData: { ...result.input.stageData, progress: stage } },
      };
    };
    const seen: {
      predecessor: KnowledgeConvergenceInput;
      baseline: KnowledgeConvergenceBaseline;
    }[] = [];
    f.host.carriedStageData = async (predecessor, baseline) => {
      seen.push({ predecessor, baseline });
      return { carried: predecessor.stageData.progress };
    };
    await f.cycle();
    expect(seen).toEqual([]);
    f.drift();
    let opened: KnowledgeConvergenceInput | null = null;
    f.host.runStage = async (stage, input, assertLease) => {
      opened ??= input;
      return runStage(stage, input, assertLease);
    };
    await f.cycle(2);
    // The predecessor's latest input reaches the host with the successor's baseline, and the
    // successor's first stage runs on exactly what the host kept.
    expect(seen).toHaveLength(1);
    expect(seen[0]!.predecessor.stageData.progress).toBe("assessment");
    expect(seen[0]!.baseline.sourceSnapshotHash).toBe(sha256("new source"));
    expect(seen[0]!.predecessor.obligationId).not.toBe(opened!.obligationId);
    expect(opened!.stageData).toEqual({ carried: "assessment" });
  } finally {
    f.events.close();
  }
});

function observeCycleCost(f: Awaited<ReturnType<typeof fixture>>) {
  const counts = { discover: 0, replay: 0 };
  const discover = f.host.discover;
  f.host.discover = async () => {
    counts.discover++;
    return discover();
  };
  const list = f.events.list.bind(f.events);
  f.events.list = (options) => {
    if ((options?.afterSeq ?? 0) === 0) counts.replay++;
    return list(options);
  };
  return counts;
}

it("observes an idle current repository with one discovery and one canonical replay per cycle", async () => {
  const f = await fixture();
  try {
    for (let stage = 0; stage < 7; stage++) await f.cycle();
    await f.cycle();
    const counts = observeCycleCost(f);
    expect(await f.cycle()).toMatchObject({ state: "idle", outstanding: 0 });
    expect(counts).toEqual({ discover: 1, replay: 1 });
  } finally {
    f.events.close();
  }
});

it("observes a waiting dependency with one discovery and one canonical replay per cycle", async () => {
  const f = await fixture();
  f.host.runStage = async (_stage, input) => ({
    state: "waiting_authority",
    input,
    assignmentId: null,
    leaseGeneration: null,
    failureCode: "knowledge_authority_unavailable",
    dependencyHash: sha256("authority"),
    nextStage: null,
  });
  try {
    await f.cycle();
    const counts = observeCycleCost(f);
    expect(await f.cycle()).toMatchObject({ state: "waiting_authority", outstanding: 1 });
    expect(counts).toEqual({ discover: 1, replay: 1 });
  } finally {
    f.events.close();
  }
});

it("discovers again for the closing status after a stage settles", async () => {
  const f = await fixture();
  try {
    const counts = observeCycleCost(f);
    await f.cycle();
    expect(f.calls).toEqual(["assessment"]);
    expect(counts.discover).toBe(2);
  } finally {
    f.events.close();
  }
});

it("reports the settled stage with the debt unknown when the closing scan is abandoned, and fails on any other error", async () => {
  const f = await fixture();
  const gaveWay = new Error("the scan gave way");
  const scanAbandoned = (error: unknown) => error === gaveWay;
  const discover = f.host.discover;
  const closingScanFailsWith = (error: Error) => {
    let scans = 0;
    f.host.discover = async () => {
      if (++scans > 1) throw error;
      return discover();
    };
  };
  const turn = () =>
    processKnowledgeConvergence({
      ...f,
      workerId: "worker",
      maximumStages: 1,
      writableEventSchemaVersion: 4,
      scanAbandoned,
    });
  try {
    closingScanFailsWith(gaveWay);
    expect(await turn()).toMatchObject({ state: "queued", outstanding: 1, debtCounts: null });
    expect(f.calls).toEqual(["assessment"]);
    closingScanFailsWith(new Error("the scan failed"));
    await expect(turn()).rejects.toThrow("the scan failed");
    f.host.discover = async () => {
      throw gaveWay;
    };
    await expect(turn()).rejects.toBe(gaveWay);
  } finally {
    f.events.close();
  }
});

it("names the count that opened a turn as the last one when its closing scan is abandoned", async () => {
  const f = await fixture();
  const gaveWay = new Error("the scan gave way");
  const discover = f.host.discover;
  const turn = (at: string, normalization: number, closes: boolean) => {
    let scans = 0;
    f.host.discover = async () => {
      if (++scans > 1 && !closes) throw gaveWay;
      const baseline = await discover();
      return { ...baseline, debtCounts: { ...baseline.debtCounts, normalization } };
    };
    return processKnowledgeConvergence({
      ...f,
      workerId: "worker",
      maximumStages: 1,
      writableEventSchemaVersion: 4,
      now: () => new Date(at),
      scanAbandoned: (error) => error === gaveWay,
    });
  };
  try {
    // One obligation through three turns: it was opened with 10, and the second turn closed at 7.
    await turn("2027-01-01T01:00:00.000Z", 10, true);
    await turn("2027-01-01T02:00:00.000Z", 7, true);
    expect(await turn("2027-01-01T03:00:00.000Z", 5, false)).toMatchObject({
      debtCounts: null,
      lastCountedDebt: {
        countedAt: "2027-01-01T03:00:00.000Z",
        debtCounts: { normalization: 5 },
      },
    });
  } finally {
    f.events.close();
  }
});

it("lets the host settle a stage before the pre-stage currency check rejects it", async () => {
  // digimon after ADR-0486: the owner's pre-stage check threw review_context_stale before the
  // host's stage could regenerate the review, so the review stalled at attention every cycle.
  const f = await fixture();
  const assertCurrent = f.host.assertCurrent;
  // Discovery checks the new obligation once; the waiting stage's bound context is stale after.
  let checks = 0;
  let staleContext = true;
  f.host.assertCurrent = async (input) => {
    checks += 1;
    if (checks > 1 && staleContext)
      throw Object.assign(new Error("stale"), { code: "review_context_stale" });
    return assertCurrent(input);
  };
  f.host.prepareStage = async (stage, input) => {
    staleContext = false;
    f.calls.push(`prepared:${stage}`);
    return {
      state: "current",
      input,
      assignmentId: null,
      leaseGeneration: null,
      failureCode: null,
      dependencyHash: null,
      nextStage: stage,
    };
  };
  try {
    await f.cycle(1);
    expect(f.calls).toEqual(["prepared:assessment"]);
    const recorded = f.events
      .list({ limit: 100, types: ["repository.knowledge.stage.recorded"] })
      .map((event) => event.payload as { state: string; failureCode: string | null });
    expect(recorded.some((payload) => payload.failureCode === "review_context_stale")).toBe(false);
    expect(recorded.some((payload) => payload.state === "current")).toBe(true);
  } finally {
    f.events.close();
  }
});

it("waits for provider admission without attempts and resumes the same stage when admitted", async () => {
  const f = await fixture();
  const run = f.host.runStage;
  let admitted = false;
  f.host.runStage = async (...args) => {
    if (!admitted)
      throw Object.assign(new Error("No admitted provider"), { code: "provider_not_admitted" });
    return run(...args);
  };
  f.host.dependencyCurrent = async () => !admitted;
  try {
    expect(await f.cycle()).toMatchObject({
      state: "waiting_authority",
      reason: "provider_not_admitted",
    });
    const count = f.calls.length;
    expect(await f.cycle()).toMatchObject({
      state: "waiting_authority",
      reason: "provider_not_admitted",
    });
    expect(f.calls).toHaveLength(count);
    admitted = true;
    expect(await f.cycle(8)).toMatchObject({ state: "idle", outstanding: 0 });
    expect(f.calls[0]).toBe("assessment");
  } finally {
    f.events.close();
  }
});

it("leaves a stage queued, unclaimed and without an attempt, while the turn admits no stage (ADR-0752)", async () => {
  const f = await fixture();
  let admitted = 0;
  const cycle = (maximumStages: number) =>
    processKnowledgeConvergence({
      events: f.events,
      artifacts: f.artifacts,
      host: f.host,
      workerId: "worker",
      writableEventSchemaVersion: 4,
      maximumStages,
      stageAdmitted: () => admitted-- > 0,
    });
  try {
    // The first stage too: earlier work of the turn may have spent its provider call.
    expect(await cycle(8)).toMatchObject({ state: "queued", outstanding: 1 });
    expect(f.calls).toEqual([]);
    expect(stageRecords(f)).toEqual([]);
    admitted = 1;
    expect(await cycle(8)).toMatchObject({ outstanding: 1 });
    expect(f.calls).toEqual(["assessment"]);
    expect(stageRecords(f).map((record) => [record.stage, record.state])).toEqual([
      ["assessment", "current"],
      ["canonical_review", "queued"],
    ]);
    admitted = 8;
    expect(await cycle(8)).toMatchObject({ state: "idle", outstanding: 0 });
    expect(stageRecords(f).every((record) => record.failureCode === null)).toBe(true);
  } finally {
    f.events.close();
  }
});

/** The real host: a stall's dependency is current only while the repository is at its bytes. */
function snapshotDependencies(f: Awaited<ReturnType<typeof fixture>>) {
  f.host.dependencyCurrent = async (hash) => {
    const dependency = JSON.parse(
      Buffer.from(await f.artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`)).toString("utf8"),
    ) as { snapshotHash?: string };
    return dependency.snapshotHash === (await f.host.discover()).sourceSnapshotHash;
  };
}

function stageRecords(f: Awaited<ReturnType<typeof fixture>>) {
  return f.events
    .list({ limit: 1_000 })
    .filter((event) => event.type === "repository.knowledge.stage.recorded")
    .map(
      (event) =>
        event.payload as {
          stage: string;
          state: string;
          failureCode: string | null;
          nextObligationId: string | null;
          dependencyHash: string | null;
          inputArtifactHash: string;
        },
    );
}

it("rewinds an obligation whose own commit was reset to its baseline (ADR-0600)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  try {
    // flemo, 2026-11-14: canonical integration commits, then a reset puts the baseline back.
    f.commitAt("canonical_integration");
    await f.cycle(3);
    f.revert();
    await f.cycle();
    expect(stageRecords(f).at(-1)).toMatchObject({
      stage: "normalization_generation",
      state: "stale",
      failureCode: "source_bytes_changed",
    });
    for (let index = 0; index < 12 && !f.current(); index++) await f.cycle(8);
    expect(f.current()).toBe(true);
    // One stale record, then one rewind to assessment; no stale and queued pairs repeat.
    expect(stageRecords(f).filter((record) => record.state === "stale")).toHaveLength(1);
    expect(f.calls.filter((stage) => stage === "assessment")).toHaveLength(2);
    // ADR-0967: stage results are reused by input hash, so the restart shares no input with the run
    // whose effects were undone.
    const inputs = stageRecords(f)
      .filter((record) => record.state === "current")
      .map((record) => record.inputArtifactHash);
    expect(new Set(inputs).size).toBe(inputs.length);
  } finally {
    f.events.close();
  }
});

it("never requeues a stale stage at bytes the repository has left", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  try {
    f.commitAt("canonical_integration");
    await f.cycle(3);
    f.revert();
    await f.cycle();
    const before = stageRecords(f).length;
    await f.cycle(1);
    const after = stageRecords(f).slice(before);
    expect(after.some((record) => record.stage === "normalization_generation")).toBe(false);
    expect(after[0]).toMatchObject({ stage: "assessment" });
  } finally {
    f.events.close();
  }
});

it("settles a mismatch that never clears as retry exhaustion instead of looping (ADR-0600)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  // The stage keeps reading bytes the repository was never at, though discovery sees no move.
  f.host.assertCurrent = async (input) => {
    if (input.receipts.length > 0)
      throw Object.assign(new Error("drift"), { code: "source_bytes_changed" });
  };
  try {
    for (let index = 0; index < 24; index++) await f.cycle();
    const records = stageRecords(f);
    expect(records.at(-1)).toMatchObject({
      state: "attention_required",
      failureCode: "knowledge_retry_exhausted",
    });
    const settled = records.length;
    await f.cycle();
    await f.cycle();
    expect(stageRecords(f)).toHaveLength(settled);
  } finally {
    f.events.close();
  }
});

it("settles an obligation whose effects keep being undone as attention after three rewinds (ADR-0600)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  try {
    // Every run commits at canonical integration and something resets it, again and again.
    f.commitAt("canonical_integration");
    await f.cycle(3);
    for (let round = 0; round < 6; round++) {
      f.revert();
      await f.cycle();
      f.commitAt("canonical_integration");
      await f.cycle(3);
    }
    const records = stageRecords(f);
    const undone = records.filter(
      (record) => record.failureCode === "knowledge_effect_undone_repeatedly",
    );
    expect(undone).toHaveLength(1);
    // The event contract needs a dependency for attention; it is bound to the current bytes.
    expect(undone[0]).toMatchObject({
      state: "attention_required",
      nextObligationId: null,
      dependencyHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    });
    expect(records.at(-1)).toBe(undone[0]);
    // ADR-0967: every restart has inputs of its own, also apart from the restarts before it.
    const inputs = records
      .filter((record) => record.state === "current")
      .map((record) => record.inputArtifactHash);
    expect(new Set(inputs).size).toBe(inputs.length);
    // Three rewinds restarted assessment; the fourth undo stopped the obligation.
    expect(f.calls.filter((stage) => stage === "assessment")).toHaveLength(4);
    const settled = records.length;
    f.revert();
    await f.cycle(3);
    await f.cycle(3);
    expect(stageRecords(f)).toHaveLength(settled);
  } finally {
    f.events.close();
  }
});

// ADR-0902: `stages` is how far the obligation got before the repository moved away.
it.each([1, 3])(
  "runs stages again when the repository returns to bytes whose obligation was superseded after %i stages",
  async (stages) => {
    const f = await fixture();
    snapshotDependencies(f);
    try {
      await f.cycle(stages);
      // Five returns without any commit of Lervo's own, as a branch switch makes them.
      for (let visit = 0; visit < 5; visit++) {
        f.drift();
        await f.cycle();
        f.revert();
        const before = f.calls.length;
        await f.cycle();
        expect(f.calls.length).toBe(before + 1);
      }
      for (let index = 0; index < 12 && !f.current(); index++) await f.cycle(8);
      expect(f.current()).toBe(true);
      expect(stageRecords(f).some((record) => record.state === "attention_required")).toBe(false);
      expect(f.events.verifyIntegrity().valid).toBe(true);
    } finally {
      f.events.close();
    }
  },
);

it("opens another obligation when the superseded one never ran a stage (ADR-0902)", async () => {
  const f = await fixture();
  const discover = () =>
    discoverKnowledgeConvergenceObligation(f, new Date(), () =>
      replayKnowledgeConvergence(f.events),
    );
  try {
    await discover();
    f.drift();
    await discover();
    f.revert();
    await discover();
    const open = replayKnowledgeConvergence(f.events).filter((row) => row.outcome === null);
    expect(open.map((row) => row.baseline.payload.sourceSnapshotHash)).toEqual([sha256("source")]);
    // The open obligation now matches, so another look records nothing.
    const recorded = f.events.list({ limit: 1_000 }).length;
    await discover();
    expect(f.events.list({ limit: 1_000 })).toHaveLength(recorded);
  } finally {
    f.events.close();
  }
});

it("counts undone commits across superseded obligations, so three re-applies stay the most (ADR-0902)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  try {
    // Each commit is followed by other bytes and then by a return to the bytes before the commit.
    for (let round = 0; round < 7; round++) {
      f.commitAt("canonical_integration");
      await f.cycle(3);
      f.drift();
      await f.cycle();
      f.revert();
    }
    await f.cycle(3);
    const records = stageRecords(f);
    expect(records.at(-1)).toMatchObject({
      stage: "assessment",
      state: "attention_required",
      failureCode: "knowledge_effect_undone_repeatedly",
      dependencyHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    });
    // The first run and three more; every later return is stopped before its first stage.
    expect(f.calls.filter((stage) => stage === "canonical_integration")).toHaveLength(4);
    const settled = records.length;
    await f.cycle(3);
    await f.cycle(3);
    expect(stageRecords(f)).toHaveLength(settled);
  } finally {
    f.events.close();
  }
});

it("adds the rewinds of a superseded obligation to its successor's (ADR-0902)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  const commitAndUndo = async () => {
    f.commitAt("canonical_integration");
    await f.cycle(3);
    f.revert();
    await f.cycle();
  };
  try {
    // Two undone commits inside the first obligation, then other bytes supersede it.
    await commitAndUndo();
    await commitAndUndo();
    f.drift();
    await f.cycle();
    f.revert();
    await f.cycle();
    // The successor may re-apply once more; the undo after that stops it.
    await commitAndUndo();
    await commitAndUndo();
    await commitAndUndo();
    const records = stageRecords(f);
    expect(records.at(-1)).toMatchObject({
      failureCode: "knowledge_effect_undone_repeatedly",
    });
    expect(f.calls.filter((stage) => stage === "canonical_integration")).toHaveLength(4);
  } finally {
    f.events.close();
  }
});

it("stops a new opening whose superseded obligation already spent its three rewinds (ADR-0902)", async () => {
  const f = await fixture();
  snapshotDependencies(f);
  try {
    for (let rewind = 0; rewind < 3; rewind++) {
      f.commitAt("canonical_integration");
      await f.cycle(3);
      f.revert();
      await f.cycle();
    }
    // The fourth commit meets other bytes, so only the supersession shows that it was undone.
    f.commitAt("canonical_integration");
    await f.cycle(3);
    f.drift();
    await f.cycle();
    f.revert();
    const ran = f.calls.length;
    await f.cycle(3);
    await f.cycle(3);
    expect(f.calls).toHaveLength(ran);
    expect(stageRecords(f).at(-1)).toMatchObject({
      state: "attention_required",
      failureCode: "knowledge_effect_undone_repeatedly",
    });
  } finally {
    f.events.close();
  }
});

it("applies finished work once when the owner undoes its commit afterwards (ADR-0902)", async () => {
  const f = await fixture();
  const discover = f.host.discover;
  const first = await discover();
  // The same bytes hold the same debt again, so the return meets the finished obligation.
  f.host.discover = async () => {
    const found = await discover();
    return found.sourceSnapshotHash === first.sourceSnapshotHash ? first : found;
  };
  const obligationsAtFirstBytes = () =>
    replayKnowledgeConvergence(f.events).filter(
      (row) => row.baseline.payload.sourceSnapshotHash === first.sourceSnapshotHash,
    );
  try {
    f.commitAt("canonical_integration");
    await f.cycle(knowledgeConvergenceStages.length);
    await f.cycle(knowledgeConvergenceStages.length);
    expect(obligationsAtFirstBytes().map((row) => row.outcome?.payload.terminalState)).toEqual([
      "current",
    ]);
    const ran = f.calls.length;

    f.revert();
    await f.cycle(knowledgeConvergenceStages.length);
    await f.cycle(knowledgeConvergenceStages.length);
    expect(f.calls).toHaveLength(ran);
    expect(f.calls.filter((stage) => stage === "canonical_integration")).toHaveLength(1);
    expect(obligationsAtFirstBytes()).toHaveLength(1);
  } finally {
    f.events.close();
  }
});

// ADR-0820: a foreground turn settles the stage as a wait, and the resumed stage used to start its
// count again, so a failure that kept returning between turns never reached attention.
it("keeps a failure's attempts across a foreground yield, so its repeats reach attention", async () => {
  const f = await fixture();
  let clock = Date.parse("2026-12-10T19:00:00.000Z");
  const outcomes = ["load", "load", "yield", "load", "load"];
  f.host.runStage = async () => {
    const outcome = outcomes.shift();
    if (outcome === "yield")
      throw Object.assign(new Error("A turn is running."), { code: "knowledge_foreground_yield" });
    throw Object.assign(new Error("The review context could not be loaded."), {
      code: "review_context_unavailable",
      cause: Object.assign(new Error("private /path detail"), { code: "EBUSY" }),
    });
  };
  // The yield's wait is over by the next cycle.
  f.host.dependencyCurrent = async () => false;
  const cycle = () => f.cycle(1, 4, () => new Date(clock));
  try {
    expect(await cycle()).toMatchObject({ retry: { attemptCount: 1, attemptLimit: 4 } });
    clock += 60_000;
    expect(await cycle()).toMatchObject({ retry: { attemptCount: 2 } });
    clock += 120_000;
    expect(await cycle()).toMatchObject({
      state: "waiting_authority",
      reason: "knowledge_foreground_yield",
    });
    const wait = f.events
      .list({ limit: 100 })
      .findLast((event) => event.type === "repository.knowledge.stage.recorded")!;
    // The yield spent no attempt: the wait keeps the two failures before it.
    expect(wait.payload).toMatchObject({ state: "waiting_authority", attemptCount: 2 });
    expect(await cycle()).toMatchObject({
      state: "retry_scheduled",
      reason: "review_context_load_failed",
      retry: { attemptCount: 3, attemptLimit: 4 },
    });
    clock += 240_000;
    expect(await cycle()).toMatchObject({
      state: "attention_required",
      reason: "review_context_load_failed",
    });
    expect(outcomes).toHaveLength(0);
  } finally {
    f.events.close();
  }
});

it("spends no attempt on a foreground yield, so turns that keep running never exhaust a stage", async () => {
  const f = await fixture();
  const run = f.host.runStage;
  let yields = 20;
  f.host.runStage = async (...args) => {
    if (yields-- > 0)
      throw Object.assign(new Error("A turn is running."), { code: "knowledge_foreground_yield" });
    return run(...args);
  };
  f.host.dependencyCurrent = async () => false;
  try {
    for (let index = 0; index < 20; index++)
      expect(await f.cycle()).toMatchObject({
        state: "waiting_authority",
        reason: "knowledge_foreground_yield",
      });
    expect(await f.cycle(8)).toMatchObject({ state: "idle", outstanding: 0 });
    expect(f.calls[0]).toBe("assessment");
  } finally {
    f.events.close();
  }
});
