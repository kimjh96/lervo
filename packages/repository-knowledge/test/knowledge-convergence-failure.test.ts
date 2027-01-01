import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  ContextPreparationError,
  instructionSourceFromBytes,
  readRepositoryFile,
} from "@lervo/context";
import { LervoProjectError, loadDocumentRegistry } from "@lervo/project";
import { expect, it } from "vitest";
import {
  convergenceRetryLimit,
  convergenceStageFailureRecord,
  normalizedConvergenceFailure,
  reevaluatedConvergenceFailure,
  settledConvergenceFailureState,
  unclassifiedFailureCause,
  VERIFICATION_FAILURE_CODES,
} from "../src/knowledge-convergence-failure.js";
import { KnowledgeStageLintError } from "../src/knowledge-stage-lint.js";

const RULE = "docs/instructions/generated/rule_b55c6d922f40eccc7a60f1c2.md";
const stopped = () =>
  new KnowledgeStageLintError("Deterministic lint failed after canonical integration.", [
    { code: "publication_missing", severity: "error", path: RULE, message: "missing" },
  ]);
const failureRecord = (code: string, error: unknown) =>
  convergenceStageFailureRecord({
    code,
    error,
    evaluationContract: undefined,
    state: {
      snapshotHash: "sha256:s",
      obligationId: "kconv_1",
      baseline: { delegationHash: "sha256:d" },
    } as never,
    stage: "assessment",
    now: new Date("2026-12-09T15:17:47.000Z"),
  });

it("normalizes managed verification cancellation without retrying it as a transient error", () => {
  expect(normalizedConvergenceFailure({ code: "cancelled" })).toBe("knowledge_cancelled");
  expect(normalizedConvergenceFailure({ code: "knowledge_verification_failed" })).toBe(
    "knowledge_verification_failed",
  );
  expect(normalizedConvergenceFailure({ code: "knowledge_job_transient_failure" })).toBe(
    "knowledge_job_transient_failure",
  );
});

it("separates untyped host failures from typed transient failures", () => {
  // A failed Git child process carries its numeric exit status, not a convergence code.
  expect(normalizedConvergenceFailure(Object.assign(new Error("git"), { code: 128 }))).toBe(
    "knowledge_stage_failure_unclassified",
  );
  expect(normalizedConvergenceFailure({ code: "unrecognized_failure" })).toBe(
    "knowledge_stage_failure_unclassified",
  );
  expect(normalizedConvergenceFailure(new Error("plain"))).toBe(
    "knowledge_stage_failure_unclassified",
  );
  expect(normalizedConvergenceFailure({ code: "knowledge_integration_target_unavailable" })).toBe(
    "knowledge_integration_target_unavailable",
  );
});

it("bounds untyped failures more tightly than typed transient failures", () => {
  expect(convergenceRetryLimit("knowledge_job_transient_failure")).toBe(16);
  expect(convergenceRetryLimit("knowledge_materialization_busy")).toBe(16);
  expect(convergenceRetryLimit("knowledge_stage_failure_unclassified")).toBe(4);
  expect(convergenceRetryLimit("knowledge_integration_target_unavailable")).toBeNull();
});

it("retries a verification the host could not run, never one that ran and failed", () => {
  expect(normalizedConvergenceFailure({ code: "knowledge_verification_environment_failed" })).toBe(
    "knowledge_verification_environment_failed",
  );
  expect(convergenceRetryLimit("knowledge_verification_environment_failed")).toBe(4);
  expect(normalizedConvergenceFailure({ code: "knowledge_verification_timed_out" })).toBe(
    "knowledge_verification_timed_out",
  );
  expect(convergenceRetryLimit("knowledge_verification_timed_out")).toBeNull();
  expect(convergenceRetryLimit("knowledge_verification_failed")).toBeNull();
  // Each failure the host may have caused is reevaluated later; a source failure is not.
  for (const code of [
    "knowledge_stage_failure_unclassified",
    "knowledge_verification_environment_failed",
    "knowledge_verification_timed_out",
  ])
    expect(reevaluatedConvergenceFailure(code)).toBe(true);
  expect(reevaluatedConvergenceFailure("knowledge_verification_failed")).toBe(false);
  // Every verification code names its failed command in the status.
  expect([...VERIFICATION_FAILURE_CODES].sort()).toEqual([
    "knowledge_verification_environment_failed",
    "knowledge_verification_failed",
    "knowledge_verification_timed_out",
  ]);
});

it("retries a typed normalizer timeout while retaining other compile failures", () => {
  expect(
    normalizedConvergenceFailure({ code: "knowledge_compile_failed", processStatus: "timed_out" }),
  ).toBe("knowledge_job_transient_failure");
  expect(
    normalizedConvergenceFailure({ code: "knowledge_compile_failed", processStatus: "failed" }),
  ).toBe("knowledge_compile_failed");
  expect(normalizedConvergenceFailure({ code: "knowledge_compile_failed" })).toBe(
    "knowledge_compile_failed",
  );
  expect(
    normalizedConvergenceFailure({
      code: "knowledge_compile_failed",
      message: "The provider compiler executable version could not be determined.",
    }),
  ).toBe("knowledge_job_transient_failure");
});

it("types a project manifest that lervo upgrade briefly rewrites as a transient failure", () => {
  // digimon: a stage read `.lervo/project.yaml` while `lervo upgrade` was rewriting it.
  const code = normalizedConvergenceFailure({ code: "not_initialized" });
  expect(code).toBe("knowledge_project_unavailable");
  expect(convergenceRetryLimit(code)).toBe(16);
  expect(normalizedConvergenceFailure({ code: "knowledge_verification_modified_sources" })).toBe(
    "knowledge_verification_modified_sources",
  );
});

it("keeps an unclassified failure's identifier-shaped code and name, never its message", () => {
  expect(
    unclassifiedFailureCause(
      Object.assign(new TypeError("private /path detail"), { code: "ERR_SOMETHING_NEW" }),
    ),
  ).toEqual({ code: "ERR_SOMETHING_NEW", name: "TypeError" });
  expect(unclassifiedFailureCause({ code: "has spaces and /paths", name: "x y" })).toEqual({
    code: null,
    name: null,
  });
  expect(unclassifiedFailureCause(null)).toEqual({ code: null, name: null });
});

it("waits for a recovery only where a write may be unfinished, not for one refused before it", () => {
  const settled = (code: string) =>
    settledConvergenceFailureState(normalizedConvergenceFailure({ code }));
  expect(settled("knowledge_recovery_invalid")).toBe("recovery_required");
  expect(settled("knowledge_journal_unrecoverable")).toBe("attention_required");
  expect(normalizedConvergenceFailure({ code: "knowledge_journal_unrecoverable" })).toBe(
    "knowledge_journal_unrecoverable",
  );
});

it("keeps a claim outside the stage's responsibility apart from an overlap, and never retries it", () => {
  expect(normalizedConvergenceFailure({ code: "assignment_path_outside_responsibility" })).toBe(
    "assignment_path_outside_responsibility",
  );
  expect(normalizedConvergenceFailure({ code: "assignment_path_conflict" })).toBe(
    "assignment_path_conflict",
  );
  expect(convergenceRetryLimit("assignment_path_outside_responsibility")).toBeNull();
  expect(reevaluatedConvergenceFailure("assignment_path_outside_responsibility")).toBe(false);
});

it("names the refused stage on a path conflict's record, so its hold can find the stage's paths", () => {
  const record = (code: string, error: unknown = {}) =>
    convergenceStageFailureRecord({
      code,
      error,
      evaluationContract: undefined,
      state: {
        snapshotHash: `sha256:${"1".repeat(64)}`,
        obligationId: "kob_0123456789abcdef01234567",
        baseline: { delegationHash: `sha256:${"2".repeat(64)}` },
      } as Parameters<typeof convergenceStageFailureRecord>[0]["state"],
      stage: "normalization_apply",
      now: new Date("2026-11-27T00:00:00.000Z"),
    });
  expect(record("assignment_path_conflict")).toEqual({
    schemaVersion: 1,
    kind: "stage_failure",
    code: "assignment_path_conflict",
    evaluationContract: "adr-0532",
    snapshotHash: `sha256:${"1".repeat(64)}`,
    delegationHash: `sha256:${"2".repeat(64)}`,
    evidenceHash: null,
    obligationId: "kob_0123456789abcdef01234567",
    stage: "normalization_apply",
  });
  const outside = record("assignment_path_outside_responsibility", {
    dependencyHash: `sha256:${"3".repeat(64)}`,
  });
  expect(outside).not.toHaveProperty("obligationId");
  expect(outside).toMatchObject({ evidenceHash: `sha256:${"3".repeat(64)}` });
});

it("makes a lint stop one of its own, which names the finding and no clock retries, which names the finding and is not tried again on a clock", () => {
  const error = stopped();
  expect(normalizedConvergenceFailure(error)).toBe("knowledge_lint_failed");
  expect(convergenceRetryLimit("knowledge_lint_failed")).toBeNull();
  const record = convergenceStageFailureRecord({
    code: "knowledge_lint_failed",
    error: Object.assign(error, { watched: "sha256:watched" }),
    evaluationContract: undefined,
    state: {
      snapshotHash: "sha256:s",
      obligationId: "kconv_1",
      baseline: { delegationHash: "sha256:d" },
    } as never,
    stage: "canonical_integration",
    now: new Date("2026-12-02T12:00:00.000Z"),
  });
  expect(record).toMatchObject({
    code: "knowledge_lint_failed",
    findings: [{ code: "publication_missing", path: RULE }],
    watched: "sha256:watched",
  });
  expect(record).not.toHaveProperty("reevaluateAt");
});

it("retries a review context that could not load and names no document, keeping a named document content-bound", () => {
  // The Mac's 12-09 assessment: the instruction set failed to load and no document was named.
  // The registry error wraps the I/O error under it, which is the original cause.
  const wrapped = Object.assign(new Error("The review context could not be loaded."), {
    code: "review_context_unavailable",
    cause: Object.assign(new Error("registry"), {
      code: "document_layout_conflict",
      cause: Object.assign(new Error("private /path detail"), { code: "EIO" }),
    }),
  });
  const code = normalizedConvergenceFailure(wrapped);
  expect(code).toBe("review_context_load_failed");
  expect(convergenceRetryLimit(code)).toBe(4);
  expect(reevaluatedConvergenceFailure(code)).toBe(true);
  const record = convergenceStageFailureRecord({
    code,
    error: wrapped,
    evaluationContract: undefined,
    state: {
      snapshotHash: "sha256:s",
      obligationId: "kconv_1",
      baseline: { delegationHash: "sha256:d" },
    } as never,
    stage: "assessment",
    now: new Date("2026-12-09T15:17:47.000Z"),
  });
  // The record keeps the original cause's identifiers, never its message.
  expect(record).toMatchObject({
    code: "review_context_load_failed",
    reevaluateAt: "2026-12-09T21:17:47.000Z",
    cause: { code: "EIO", name: "Error" },
  });
  // A failure that wraps nothing comes from the repository's state, such as an empty instruction
  // set; a document read failure names its document, in the error or a cause under it.
  for (const named of [
    Object.assign(new Error("No instruction applies."), { code: "review_context_unavailable" }),
    { code: "review_context_unavailable", documentPath: "AGENTS.md" },
    {
      code: "review_context_unavailable",
      cause: Object.assign(new Error("read"), { documentPath: "docs/a.md" }),
    },
  ]) {
    expect(normalizedConvergenceFailure(named)).toBe("review_context_unavailable");
  }
  expect(convergenceRetryLimit("review_context_unavailable")).toBeNull();
  expect(reevaluatedConvergenceFailure("review_context_unavailable")).toBe(false);
});

it("retries a review context that wraps one I/O error with nothing under it", () => {
  // The bound itself: the review context error wraps exactly one error, which is the original cause.
  const wrapped = Object.assign(new Error("The review context could not be loaded."), {
    code: "review_context_unavailable",
    cause: Object.assign(new Error("private /path detail"), { code: "EBUSY" }),
  });
  const code = normalizedConvergenceFailure(wrapped);
  expect(code).toBe("review_context_load_failed");
  expect(failureRecord(code, wrapped)).toMatchObject({
    code: "review_context_load_failed",
    cause: { code: "EBUSY", name: "Error" },
  });
});

// ADR-0820: the Mac's 12-10 stall. The catalog held more owner rules than it supports, the review
// context wrapped that, and four retries and a reevaluation every six hours could not change it.
it("never retries a review context whose deciding cause says it repeats at the same snapshot", () => {
  const review = (cause: Error) =>
    Object.assign(new Error("The review context could not be loaded."), {
      code: "review_context_unavailable",
      cause,
    });
  const overflow = review(
    new ContextPreparationError(
      "instruction_catalog_overflow",
      "Instruction catalog exceeds its supported capacity.",
    ),
  );
  for (const error of [
    overflow,
    review(new ContextPreparationError("required_rule_unresolved", "Unresolved.")),
    // The chain a real layout conflict throws: document storage's failure carries no cause.
    review(new LervoProjectError("document_layout_conflict", "private /path detail")),
  ]) {
    const code = normalizedConvergenceFailure(error);
    expect(code).toBe("review_context_unavailable");
    expect(convergenceRetryLimit(code)).toBeNull();
    expect(reevaluatedConvergenceFailure(code)).toBe(false);
  }
  // The settled record names the deciding cause, so attention says what to fix.
  const record = failureRecord("review_context_unavailable", overflow);
  expect(record).toMatchObject({
    code: "review_context_unavailable",
    cause: { code: "instruction_catalog_overflow", name: "ContextPreparationError" },
  });
  expect(record).not.toHaveProperty("reevaluateAt");
  // A failure that wraps nothing has no cause to name.
  expect(
    failureRecord(
      "review_context_unavailable",
      Object.assign(new Error("No instruction applies."), { code: "review_context_unavailable" }),
    ),
  ).toMatchObject({ cause: { code: null, name: null } });
  // A read that raced a write, or a manifest `lervo upgrade` is rewriting, may clear on a retry.
  for (const cause of [
    new ContextPreparationError("document_changed_during_read", "Changed."),
    new LervoProjectError("not_initialized", "Manifest."),
  ])
    expect(normalizedConvergenceFailure(review(cause))).toBe("review_context_load_failed");
});

// Orin's review of #1658: content-bound errors often wrap a library error that declares nothing,
// so the deepest cause alone retried them. These are the chains the real readers throw.
it("lets the nearest declaring cause decide in the chains the real readers throw", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-review-context-cause-"));
  const review = (cause: unknown) =>
    Object.assign(new Error("The review context could not be loaded."), {
      code: "review_context_unavailable",
      cause,
    });
  const thrown = async (load: () => unknown) => {
    try {
      await load();
    } catch (error) {
      return review(error);
    }
    throw new Error("The reader did not fail.");
  };
  try {
    await mkdir(resolve(root, ".lervo"));
    await writeFile(resolve(root, ".lervo/documents.yaml"), "documents: [unclosed\n");
    await writeFile(resolve(root, "large.md"), "12345");
    const settled = [
      // A broken registry: invalid_yaml wraps the YAML parser's error.
      [await thrown(() => loadDocumentRegistry(root)), "invalid_yaml", "LervoProjectError"],
      // A rule that is not UTF-8: required_rule_unresolved wraps the decoder's error.
      [
        await thrown(() => instructionSourceFromBytes("AGENTS.md", Uint8Array.of(0xff), null)),
        "required_rule_unresolved",
        "ContextPreparationError",
      ],
      // A file over the byte bound wraps nothing and repeats at the same snapshot.
      [
        await thrown(() => readRepositoryFile(root, "large.md", 4)),
        "document_too_large",
        "ContextPreparationError",
      ],
    ] as const;
    for (const [error, cause, name] of settled) {
      const code = normalizedConvergenceFailure(error);
      expect(code).toBe("review_context_unavailable");
      expect(failureRecord(code, error)).toMatchObject({ cause: { code: cause, name } });
    }
    // A file system call that failed may succeed next time: the nearest declaration says so.
    const failedRead = await thrown(() => readRepositoryFile(resolve(root, "large.md/x"), "a.md"));
    const code = normalizedConvergenceFailure(failedRead);
    expect(code).toBe("review_context_load_failed");
    expect(failureRecord(code, failedRead)).toMatchObject({
      cause: { code: "document_read_failed", name: "ContextPreparationError" },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("names what a failed apply wraps, never its message", () => {
  const applied = (cause?: Error) =>
    Object.assign(new Error("apply"), { code: "knowledge_apply_failed", ...(cause && { cause }) });
  const cause = Object.assign(new Error("private /path detail"), { code: "ENOSPC" });
  const record = failureRecord("knowledge_apply_failed", applied(cause));
  expect(record).toMatchObject({ cause: { code: "ENOSPC", name: "Error" } });
  expect(JSON.stringify(record)).not.toContain("private");
  expect(failureRecord("knowledge_apply_failed", applied())).toMatchObject({
    cause: { code: null, name: null },
  });
});

it("names what a failure that is not retried settles as", () => {
  expect(settledConvergenceFailureState("source_bytes_changed")).toBe("stale");
  for (const code of ["knowledge_effect_uncertain", "knowledge_rollback_failed"])
    expect(settledConvergenceFailureState(code)).toBe("recovery_required");
  for (const code of ["knowledge_provider_paused", "assignment_path_conflict"])
    expect(settledConvergenceFailureState(code)).toBe("waiting_authority");
  for (const code of ["knowledge_compile_failed", "a_code_nobody_listed"])
    expect(settledConvergenceFailureState(code)).toBe("attention_required");
});
