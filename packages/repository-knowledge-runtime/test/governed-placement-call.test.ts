import type { ProjectStorage } from "@lervo/project-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";

const admission = vi.hoisted(() => ({ purposes: [] as unknown[] }));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: vi.fn(async (context: unknown) => context),
  backgroundProviderOptions: vi.fn(() => ({})),
}));
vi.mock("../src/change-review-host.js", () => ({ knowledgeReviewCallCeiling: vi.fn() }));
vi.mock("../src/provider-admission.js", () => ({
  // The host has room for nothing else this test needs: record the purpose and refuse.
  acquireKnowledgeProviderAdmission: vi.fn(async (input: { purpose?: unknown }) => {
    admission.purposes.push(input.purpose);
    return null;
  }),
}));

const context = (remaining: number) => ({
  storage: { paths: { repositoryRoot: "/repo" } } as unknown as ProjectStorage,
  provider: "claude" as const,
  signal: new AbortController().signal,
  liveWorkPending: async () => true,
  providerQuantum: { remaining },
  now: () => new Date("2026-12-06T09:00:00.000Z"),
});

const call = (placement: boolean | "turn_rejudge") => ({
  captureId: "kcap_test",
  runPrefix: "rulescope",
  turnEventPrefix: "krsc",
  stage: "owner_rule_scope",
  ...(placement === true
    ? { placement: true }
    : placement === "turn_rejudge"
      ? { turnRejudge: true }
      : {}),
});

const run = (remaining: number, placement: boolean | "turn_rejudge") =>
  runGovernedCaptureCall({
    context: context(remaining),
    call: call(placement),
    systemPrompt: "",
    catalogEntries: [],
    sourceRevision: "0".repeat(40),
    request: async () => ({}) as never,
  });

describe("a governed placement call (ADR-0733)", () => {
  beforeEach(() => {
    admission.purposes.length = 0;
  });

  it("is not held by a spent cycle quantum, and asks admission as a placement", async () => {
    // Capture spent the cycle's one call: an ordinary call stops before admission.
    expect(await run(0, false)).toEqual({
      status: "deferred",
      reason: "knowledge_capacity_unavailable",
    });
    expect(admission.purposes).toEqual([]);
    // A placement call goes on to admission, with its purpose.
    await run(0, true);
    expect(admission.purposes).toEqual(["owner_rule_placement"]);
  });

  it("asks admission with no purpose for an ordinary call", async () => {
    await run(1, false);
    expect(admission.purposes).toEqual([undefined]);
  });
});

describe("a turn rejudgment call (ADR-0745)", () => {
  beforeEach(() => {
    admission.purposes.length = 0;
  });

  it("is not held by a spent cycle quantum, and asks admission as a turn rejudgment", async () => {
    await run(0, "turn_rejudge");
    expect(admission.purposes).toEqual(["owner_rule_turn_rejudge"]);
  });
});
