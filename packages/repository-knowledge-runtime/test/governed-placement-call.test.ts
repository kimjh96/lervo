import type { ProjectStorage } from "@lervo/project-storage";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { admittedBackgroundContext } from "../src/background-provider.js";
import { knowledgeReviewCallCeiling } from "../src/change-review-host.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";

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
    ? { purpose: "owner_rule_placement" as const }
    : placement === "turn_rejudge"
      ? { purpose: "owner_rule_turn_rejudge" as const }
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
      reason: "knowledge_turn_quantum_spent",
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

describe("a governed call that was put off", () => {
  const refuse = (code: string) => Object.assign(new Error(code), { code });
  const noted = async (remaining = 1) => {
    const noteDeferredCall = vi.fn();
    const answer = await runGovernedCaptureCall({
      context: { ...context(remaining), noteDeferredCall },
      call: call(false),
      systemPrompt: "",
      catalogEntries: [],
      sourceRevision: "0".repeat(40),
      request: async () => ({}) as never,
    });
    return { answer, notes: noteDeferredCall.mock.calls };
  };

  it("tells the cycle its stage and each reason apart", async () => {
    const expected = (reason: string) => ({
      answer: { status: "deferred", reason },
      notes: [["owner_rule_scope", reason]],
    });
    expect(await noted(0)).toEqual(expected("knowledge_turn_quantum_spent"));
    expect(await noted()).toEqual(expected("knowledge_capacity_unavailable"));
    for (const code of ["knowledge_foreground_yield", "knowledge_provider_paused"]) {
      vi.mocked(acquireKnowledgeProviderAdmission).mockRejectedValueOnce(refuse(code));
      expect(await noted()).toEqual(expected(code));
    }
    vi.mocked(admittedBackgroundContext).mockRejectedValueOnce(refuse("provider_not_admitted"));
    expect(await noted()).toEqual(expected("provider_not_admitted"));
    vi.mocked(knowledgeReviewCallCeiling).mockRejectedValueOnce(new Error("no delegation"));
    expect(await noted()).toEqual(expected("knowledge_authority_unavailable"));
  });

  it("tells the cycle nothing when the call ran and failed", async () => {
    vi.mocked(acquireKnowledgeProviderAdmission).mockResolvedValueOnce({
      observationHash: "sha256:0",
      release: async () => {},
    } as never);
    const noteDeferredCall = vi.fn();
    await runGovernedCaptureCall({
      context: { ...context(1), noteDeferredCall },
      call: call(false),
      systemPrompt: "",
      catalogEntries: [],
      sourceRevision: "0".repeat(40),
      request: async () => {
        throw new Error("the request could not be built");
      },
    }).catch(() => undefined);
    expect(noteDeferredCall).not.toHaveBeenCalled();
  });
});
