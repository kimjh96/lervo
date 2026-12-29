import type { ProjectStorage } from "@lervo/project-storage";
import { createNoCapabilityProviderJsonRunner } from "@lervo/repository-knowledge-compiler";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  admittedBackgroundContext,
  backgroundProviderOptions,
} from "../src/background-provider.js";
import { knowledgeReviewCallCeiling } from "../src/change-review-host.js";
import { runGovernedCaptureCall } from "../src/instruction-capture-assessment.js";
import { governedKnowledgeRuleReviewAsk } from "../src/knowledge-rule-review-ask.js";
import { acquireKnowledgeProviderAdmission } from "../src/provider-admission.js";

const admission = vi.hoisted(() => ({ purposes: [] as unknown[] }));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: vi.fn(async (context: unknown) => context),
  backgroundProviderOptions: vi.fn(() => ({})),
}));
// No provider runs here: a test that is admitted says how preparing the runner ends.
vi.mock("@lervo/repository-knowledge-compiler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-knowledge-compiler")>()),
  createNoCapabilityProviderJsonRunner: vi.fn(),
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

  /** An ordinary call that was admitted, with what it spent and how it gave its admission back. */
  const admitted = async (
    request: () => Promise<never>,
    shared: { sharedContext?: string } = {},
  ) => {
    const release = vi.fn(async () => {});
    vi.mocked(acquireKnowledgeProviderAdmission).mockResolvedValueOnce({
      observationHash: "sha256:0",
      release,
    } as never);
    const noteDeferredCall = vi.fn();
    const governed = { ...context(1), noteDeferredCall };
    const answer = await runGovernedCaptureCall({
      context: governed,
      call: call(false),
      systemPrompt: "",
      ...shared,
      catalogEntries: [],
      sourceRevision: "0".repeat(40),
      request,
    }).catch(() => undefined);
    return {
      answer,
      notes: noteDeferredCall.mock.calls,
      remaining: governed.providerQuantum.remaining,
      released: release.mock.calls,
    };
  };

  it("prepares the runner with what its calls share, and with nothing when they share nothing", async () => {
    const prepared = vi.mocked(createNoCapabilityProviderJsonRunner);
    prepared.mockClear();
    const unread = async () => Promise.reject(new Error("not asked"));
    await admitted(unread, { sharedContext: "The rules." });
    await admitted(unread);
    expect(prepared.mock.calls.map(([options]) => options.sharedContext)).toEqual([
      "The rules.",
      undefined,
    ]);
    expect(prepared.mock.calls[1]![0]).not.toHaveProperty("sharedContext");
  });

  it("tells the cycle nothing when the call ran and failed", async () => {
    vi.mocked(createNoCapabilityProviderJsonRunner).mockResolvedValueOnce({
      provider: "claude",
      resolve: async () => ({}),
    });
    const request = vi.fn(async () => {
      throw new Error("the request could not be built");
    });
    const { notes, remaining, released } = await admitted(request);
    expect(request).toHaveBeenCalledTimes(1);
    expect(notes).toEqual([]);
    expect(remaining).toBe(0);
    expect(released).toEqual([[undefined]]);
  });

  it("spends nothing when the provider could not be prepared, and says so (pli_f35f98e8)", async () => {
    vi.mocked(createNoCapabilityProviderJsonRunner).mockRejectedValueOnce(
      new Error("The provider compiler executable version could not be determined."),
    );
    const request = vi.fn(async () => ({}) as never);
    expect(await admitted(request)).toEqual({
      answer: { status: "deferred", reason: "provider_not_admitted" },
      notes: [["owner_rule_scope", "provider_not_admitted"]],
      remaining: 1,
      released: [[{ unused: true }]],
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("the tier a governed call asks for", () => {
  /** Admits one call and stops it where its runner is prepared, after its options were read. */
  const tierOf = async (ask: () => Promise<unknown>) => {
    vi.mocked(backgroundProviderOptions).mockClear();
    vi.mocked(acquireKnowledgeProviderAdmission).mockResolvedValueOnce({
      observationHash: "sha256:0",
      release: async () => {},
    } as never);
    vi.mocked(createNoCapabilityProviderJsonRunner).mockRejectedValueOnce(new Error("stop here"));
    await ask();
    return vi.mocked(backgroundProviderOptions).mock.calls.map(([, tier]) => tier);
  };

  it("is the strong one for the rule review, and none for a call that names none (ADR-1068)", async () => {
    const review = governedKnowledgeRuleReviewAsk(context(1), "0".repeat(40));
    expect(
      await tierOf(() => review({ stage: "derive", systemPrompt: "", request: {} as never })),
    ).toEqual(["strong"]);
    expect(await tierOf(() => run(1, false))).toEqual([undefined]);
  });
});
