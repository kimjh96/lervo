import { rm } from "node:fs/promises";
import { providerOutputSchema } from "@lervo/schemas";
import {
  createNoCapabilityProviderJsonRunner,
  KnowledgeProviderAvailabilityError,
} from "@lervo/repository-knowledge-compiler";
import { sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import { pauseKnowledgeProvider } from "../src/provider-admission.js";
import { reviewKnowledgeJson } from "../src/provider-call.js";
import type { ConvergenceAssignmentAuthority } from "../src/workforce.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { fixture } from "./fixture.js";

vi.mock("@lervo/repository-knowledge-compiler", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/repository-knowledge-compiler")>()),
  createNoCapabilityProviderJsonRunner: vi.fn(),
}));
vi.mock("../src/background-provider.js", () => ({
  admittedBackgroundContext: async (context: unknown) => context,
  backgroundProviderOptions: () => ({}),
}));
vi.mock("../src/provider-budget.js", () => ({ reserveConvergenceProviderCall: async () => {} }));
vi.mock("../src/provider-admission.js", () => {
  let admissions = 0;
  return {
    acquireKnowledgeProviderAdmission: async () => ({
      observationHash: sha256(`admission ${(admissions += 1)}`),
      release: async () => {},
    }),
    pauseKnowledgeProvider: vi.fn(async () => {}),
  };
});

const TASK = "canonical_baseline_assessment";
const AGENT = "agt_aaaaaaaaaaaaaaaaaaaaaaaa";
const SPENT = {
  inputTokens: 10,
  cachedInputTokens: 0,
  outputTokens: 5,
  reasoningOutputTokens: 0,
  totalTokens: 15,
  contextWindow: null,
};
const UNKNOWN = {
  stage: TASK,
  status: "unavailable",
  reasonCode: "knowledge_usage_unavailable",
  usage: null,
};
const DOCUMENT = {
  path: "docs/rules.md",
  role: "decision",
  content: "# Rules\n",
  contentHash: sha256("# Rules\n"),
};
const OBSERVED = { stage: TASK, status: "observed", usage: SPENT };

let f: Awaited<ReturnType<typeof fixture>>;
/** The source the call was asked about, as the fences around the call see it. */
let source: { moved: boolean };

beforeEach(async () => {
  f = await fixture();
  source = { moved: false };
  vi.mocked(pauseKnowledgeProvider).mockClear();
});
afterEach(async () => {
  await f.storage.close();
  await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

type Answer = (signal: AbortSignal) => Promise<{ value: unknown; usage: typeof SPENT | null }>;

/** One review call answered by `answer`, asked of the fixture's real stores unless replaced. */
function review(
  answer: Answer,
  options: { signal?: AbortSignal; events?: unknown; documents?: readonly unknown[] } = {},
): ReturnType<typeof reviewKnowledgeJson> {
  vi.mocked(createNoCapabilityProviderJsonRunner).mockResolvedValue({
    resolveObserved: (_request: unknown, signal: AbortSignal) => answer(signal),
  } as unknown as Awaited<ReturnType<typeof createNoCapabilityProviderJsonRunner>>);
  const fence = () => {
    if (source.moved) throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  };
  return reviewKnowledgeJson({
    context: {
      storage: {
        ...f.storage,
        ...(options.events === undefined ? {} : { events: options.events }),
      },
      provider: "claude",
      signal: options.signal ?? new AbortController().signal,
      liveWorkPending: async () => false,
      assertSourceCurrent: async () => fence(),
      assertSourceExact: fence,
    } as unknown as ConvergenceRuntimeContext,
    state: {
      obligationId: "kconv_review_usage",
      snapshotHash: sha256("source"),
      baseline: { policyHash: sha256("policy"), delegationHash: sha256("delegation") },
      stageData: {},
      receipts: [],
    } as unknown as KnowledgeConvergenceInput,
    authority: {
      assignment: { assignmentId: "asn_review_usage" },
      agent: { agentId: AGENT },
      assertCurrent: async () => {},
    } as unknown as ConvergenceAssignmentAuthority,
    budget: { batchId: "batch", maximumCalls: 3 },
    prompt: "Review the exact sources.",
    task: TASK,
    schema: providerOutputSchema({}),
    untrustedSourceData: {},
    contextDocuments: (options.documents ?? []) as never,
    accept: (value: unknown) => value,
  });
}

const recorded = () =>
  f.events
    .list({ limit: 1_000, types: ["resource.usage.recorded"] })
    .map(({ payload }) => payload as Record<string, unknown>);

it("records an answered call once, and a replayed answer not at all", async () => {
  const answer = vi.fn<Answer>(async () => ({ value: { ok: true }, usage: SPENT }));
  await review(answer);
  await review(answer);
  expect(answer).toHaveBeenCalledOnce();
  expect(recorded()).toEqual([
    expect.objectContaining({ ...OBSERVED, agentId: AGENT, channel: "knowledge_worker" }),
  ]);
});

it.each([
  [
    "failed",
    async () => {
      throw new Error("The provider process exited with 1.");
    },
    "The provider process exited with 1.",
  ],
  [
    "ran past its time",
    async () => {
      throw Object.assign(new Error("The provider did not complete."), {
        processStatus: "timed_out",
      });
    },
    "The provider did not complete.",
  ],
  [
    "reported no counters",
    async () => ({ value: { ok: true }, usage: null }),
    "knowledge_usage_unavailable",
  ],
] as [string, Answer, string][])(
  "records a call that %s once as unknown, never as zero",
  async (_name, answer, message) => {
    await expect(review(answer)).rejects.toThrow(message);
    expect(recorded()).toEqual([expect.objectContaining(UNKNOWN)]);
  },
);

it("names the documents a call was given also when it failed", async () => {
  const outcome = review(() => Promise.reject(new Error("exit 1")), { documents: [DOCUMENT] });
  await expect(outcome).rejects.toThrow("exit 1");
  const loaded = f.events.list({ limit: 10, types: ["document.loaded"] });
  expect(loaded.map(({ payload }) => payload)).toEqual([
    expect.objectContaining({ contentHash: DOCUMENT.contentHash }),
  ]);
});

it("records what a call spent although the source moved before its answer", async () => {
  const outcome = review(async () => {
    source.moved = true;
    return { value: { stale: true }, usage: SPENT };
  });
  await expect(outcome).rejects.toMatchObject({ code: "source_bytes_changed" });
  expect(recorded()).toEqual([expect.objectContaining(OBSERVED)]);
});

it("records a call the source's move cut off once as unknown", async () => {
  const outcome = review((signal) => {
    source.moved = true;
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
    );
  });
  await expect(outcome).rejects.toMatchObject({ code: "source_bytes_changed" });
  expect(recorded()).toEqual([expect.objectContaining(UNKNOWN)]);
});

it("records each of two calls for the same question under its own identity", async () => {
  const fails: Answer = async () => {
    throw new Error("The provider process exited with 1.");
  };
  await expect(review(fails)).rejects.toThrow();
  await review(async () => ({ value: { ok: true }, usage: SPENT }));
  expect(recorded().map(({ status }) => status)).toEqual(["unavailable", "observed"]);
  expect(new Set(recorded().map(({ turnEventId }) => turnEventId)).size).toBe(2);
});

it("records no call that never reached the provider", async () => {
  source.moved = true;
  await expect(review(async () => ({ value: {}, usage: SPENT }))).rejects.toMatchObject({
    code: "source_bytes_changed",
  });
  expect(recorded()).toEqual([]);
});

it("pauses a provider that refused also when its record cannot be stored", async () => {
  const refusal = new KnowledgeProviderAvailabilityError("quota", sha256("refusal"), null);
  const outcome = review(() => Promise.reject(refusal), {
    events: {
      get: () => null,
      transact: () => {
        throw new Error("event store unavailable");
      },
    },
  });
  await expect(outcome).rejects.toMatchObject({
    code: "measurement_unavailable",
    callFailure: refusal,
  });
  expect(pauseKnowledgeProvider).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ provider: "claude", reason: "quota" }),
  );
});
