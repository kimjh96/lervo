import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectStorage } from "@lervo/project-storage";
import { recordTurnMeasurement } from "@lervo/execution-contract";
import {
  createNoCapabilityProviderJsonRunner,
  probeProviderCli,
} from "@lervo/repository-knowledge-compiler";
import { sha256 } from "@lervo/repository-knowledge";
import { openSqliteDatabase } from "@lervo/sqlite-connection";
import {
  knowledgeProviderAdmissionState,
  pauseKnowledgeProvider,
  settleKnowledgeProviderProbe,
} from "../src/provider-admission.js";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
import { probeBackgroundProviderCli } from "../src/provider-cli-probe-budget.js";
import { ADMISSION_DATABASE_NAME } from "../src/provider-admission-database.js";
import { recordKnowledgeProviderAnswer } from "../src/provider-pause-answer.js";
import { providerCliFindings } from "../src/provider-cli-findings.js";
import { readKnowledgeProviderPauseStates } from "../src/provider-admission-inspection.js";
import { reserveConvergenceProviderCall } from "../src/provider-budget.js";

vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge-compiler")>()),
  probeProviderCli: vi.fn(),
  createNoCapabilityProviderJsonRunner: vi.fn(),
}));
vi.mock("@lervo/execution-contract", async (original) => ({
  ...(await original<typeof import("@lervo/execution-contract")>()),
  recordTurnMeasurement: vi.fn(),
}));
vi.mock("../src/provider-budget.js", () => ({ reserveConvergenceProviderCall: vi.fn() }));

const roots: string[] = [];
const origin = new Date("2026-09-28T00:00:00.000Z");
const minute = 60_000;
const hour = 60 * minute;
const usage = {
  inputTokens: 10,
  cachedInputTokens: 0,
  outputTokens: 5,
  reasoningOutputTokens: 0,
  totalTokens: 15,
  contextWindow: 200000,
};
afterEach(async () => {
  vi.useRealTimers();
  vi.resetAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(provider: "claude" | "codex" = "claude") {
  vi.useFakeTimers();
  vi.setSystemTime(origin);
  const home = await mkdtemp(resolve(tmpdir(), "lervo-pause-reprobe-"));
  roots.push(home);
  await mkdir(resolve(home, ".local/bin"), { recursive: true });
  await writeFile(resolve(home, ".local/bin", provider), "installed native fixture", {
    mode: 0o700,
  });
  const directory = resolve(home, "admission");
  const storage = {
    paths: { repositoryRoot: home },
    manifest: { projectId: "prj_pause" },
    writableEventSchemaVersion: 4,
    events: { get: () => null, append: vi.fn() },
  } as unknown as ProjectStorage;
  const pause = (observation: string, resetAt: string | null = null) =>
    pauseKnowledgeProvider({
      provider,
      directory,
      reason: "quota",
      resetAt,
      observationHash: sha256(observation),
    });
  await pause("original");
  vi.mocked(probeProviderCli).mockImplementation(async (request) => {
    await request.observeUsage?.(usage);
    return { admitted: true, probeResultHash: sha256("passed") };
  });
  const run = (
    allowed: readonly ("claude" | "codex")[] = [provider],
    admissionMode: "probe" | "cached" = "probe",
  ) =>
    resolveAdmittedProviderCli({
      storage,
      preferred: provider,
      allowed,
      admissionMode,
      directory: resolve(home, "cache"),
      ports: {
        home,
        shell: "/absent-shell",
        prefixes: [],
        command: async () => ({ status: "completed", stdout: "2.1.308" }),
      },
      providerPaused: (candidate) =>
        knowledgeProviderAdmissionState({ provider: candidate, directory }),
      probe: (identity) =>
        probeBackgroundProviderCli({
          storage,
          identity,
          delegationHash: sha256("delegation"),
          maximumCalls: 8,
          liveWorkPending: async () => false,
          admissionDirectory: directory,
        }),
    });
  return {
    provider,
    directory,
    installFallback: () =>
      writeFile(
        resolve(home, ".local/bin", provider === "codex" ? "claude" : "codex"),
        "installed fallback fixture",
        { mode: 0o700 },
      ),
    pause,
    run,
    state: () => knowledgeProviderAdmissionState({ provider, directory }),
  };
}

it("re-probes a NULL reset at one hour and clears it only after native success and paid usage", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(origin.getTime() + hour - 1));
  expect((await f.run()).selected).toBeNull();
  expect(probeProviderCli).not.toHaveBeenCalled();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  expect((await f.run()).selected?.provider).toBe("claude");
  expect(await f.state()).toMatchObject({ paused: false, nextReprobeAt: null });
  expect(reserveConvergenceProviderCall).toHaveBeenCalledTimes(1);
  expect(recordTurnMeasurement).toHaveBeenCalledTimes(1);
});

it("doubles NULL-reset re-probe delays up to 24 hours without silently resuming", async () => {
  const f = await fixture();
  vi.mocked(probeProviderCli).mockResolvedValue({
    admitted: false,
    reason: "probe_timed_out",
    exposedTools: [],
  });
  let elapsed = 0;
  for (const delay of [1, 2, 4, 8, 16, 24, 24]) {
    const count = vi.mocked(probeProviderCli).mock.calls.length;
    vi.setSystemTime(new Date(origin.getTime() + elapsed + delay * hour - 1));
    expect((await f.run()).selected).toBeNull();
    expect(probeProviderCli).toHaveBeenCalledTimes(count);
    elapsed += delay * hour;
    vi.setSystemTime(new Date(origin.getTime() + elapsed));
    expect((await f.run()).selected).toBeNull();
    expect(probeProviderCli).toHaveBeenCalledTimes(count + 1);
    expect((await f.state()).paused).toBe(true);
  }
});

it("keeps a newer native failure recorded during a successful re-probe", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  vi.mocked(probeProviderCli).mockImplementation(async (request) => {
    await f.pause("newer failure");
    await request.observeUsage?.(usage);
    return { admitted: true, probeResultHash: sha256("passed") };
  });
  expect((await f.run()).selected).toBeNull();
  expect(await f.state()).toMatchObject({
    paused: true,
    observationHash: sha256("newer failure"),
    nextReprobeAt: new Date(origin.getTime() + 3 * hour).toISOString(),
  });
});

it("reports a 33-day pause and its due time while delegation excludes the provider", async () => {
  const f = await fixture();
  const now = new Date(origin.getTime() + 33 * 24 * hour);
  vi.setSystemTime(now);
  const result = await f.run(["codex"]);
  expect(probeProviderCli).not.toHaveBeenCalled();
  expect(reserveConvergenceProviderCall).not.toHaveBeenCalled();
  expect((await f.state()).paused).toBe(true);
  expect(
    providerCliFindings(
      result.projection,
      await readKnowledgeProviderPauseStates({ directory: f.directory }),
      now,
    ),
  ).toContainEqual(
    expect.objectContaining({
      code: "provider_not_admitted",
      severity: "attention",
      actor: "provider admission",
      detail: expect.stringContaining(
        `age_ms=${33 * 24 * hour}:next_reprobe_at=${new Date(origin.getTime() + hour).toISOString()}`,
      ),
    }),
  );
});

it("does not probe during cached-only observation or before a known reset", async () => {
  const f = await fixture();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  await f.run(["claude"], "cached");
  expect(probeProviderCli).not.toHaveBeenCalled();
  await f.pause("known reset", new Date(origin.getTime() + 5 * hour).toISOString());
  const paused = await f.run();
  expect(probeProviderCli).not.toHaveBeenCalled();
  // pli_91e2319f: the paused candidate names its pause in the projection and the waiting finding.
  expect(paused.projection.providers).toEqual([
    expect.objectContaining({ admitted: false, reason: "provider_paused" }),
  ]);
  expect(providerCliFindings(paused.projection)).toContainEqual(
    expect.objectContaining({
      code: "provider_not_admitted",
      detail: expect.stringMatching(/:provider_paused$/u),
    }),
  );
});

it("requires a paid native Codex availability result after its model-input contract passes", async () => {
  const f = await fixture("codex");
  vi.setSystemTime(new Date(origin.getTime() + hour));
  vi.mocked(createNoCapabilityProviderJsonRunner).mockResolvedValue({
    provider: "codex",
    resolve: vi.fn(),
    resolveObserved: vi.fn(async (request: unknown) => ({
      value: {
        nonce: (request as { untrustedSourceData: { nonce: string } }).untrustedSourceData.nonce,
      },
      usage,
    })),
  });
  expect((await f.run()).selected?.provider).toBe("codex");
  expect(createNoCapabilityProviderJsonRunner).toHaveBeenCalledTimes(1);
  expect(reserveConvergenceProviderCall).toHaveBeenCalledTimes(1);
  expect(recordTurnMeasurement).toHaveBeenCalledTimes(1);
  expect((await f.state()).paused).toBe(false);
});

it("requires fresh recovery even for an already admitted cached executable", async () => {
  const f = await fixture();
  const prior = await f.state();
  await settleKnowledgeProviderProbe({
    provider: f.provider,
    directory: f.directory,
    priorObservationHash: prior.observationHash,
    priorObservedAt: prior.observedAt,
    observationHash: sha256("manual recovery"),
  });
  expect((await f.run()).selected?.provider).toBe("claude");
  await f.pause("quota after cached admission");
  vi.mocked(probeProviderCli).mockClear();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  expect((await f.run()).selected?.provider).toBe("claude");
  expect(probeProviderCli).toHaveBeenCalledTimes(1);
  expect((await f.state()).paused).toBe(false);
});

it.each([
  {
    stage: "preflight",
    failure: { code: "knowledge_compile_failed", processStatus: "timed_out" },
    reason: "probe_timed_out",
  },
  {
    stage: "preflight",
    failure: { code: "knowledge_compile_policy_violation", probeFailureReason: "probe_timed_out" },
    reason: "probe_timed_out",
  },
  {
    stage: "call",
    failure: { code: "knowledge_compile_failed", processStatus: "timed_out" },
    reason: "probe_timed_out",
  },
  { stage: "call", failure: { code: "knowledge_compile_failed" }, reason: "probe_failed" },
  {
    stage: "call",
    failure: { code: "knowledge_compile_policy_violation" },
    reason: "probe_failed",
  },
  { stage: "invalid_nonce", failure: {}, reason: "probe_failed" },
])(
  "continues to an allowed fallback after $stage returns $reason",
  async ({ stage, failure, reason }) => {
    const f = await fixture("codex");
    await f.installFallback();
    vi.setSystemTime(new Date(origin.getTime() + hour));
    const error = Object.assign(new Error("native re-probe failed"), failure);
    if (stage === "preflight")
      vi.mocked(createNoCapabilityProviderJsonRunner).mockRejectedValue(error);
    else
      vi.mocked(createNoCapabilityProviderJsonRunner).mockResolvedValue({
        provider: "codex",
        resolve: vi.fn(),
        resolveObserved:
          stage === "invalid_nonce"
            ? vi.fn(async () => ({ value: { nonce: "wrong" }, usage }))
            : vi.fn().mockRejectedValue(error),
      });
    const result = await f.run(["codex", "claude"]);
    expect(result.selected?.provider).toBe("claude");
    expect(result.projection.providers).toContainEqual(
      expect.objectContaining({ provider: "codex", admitted: false, reason }),
    );
    expect(await f.state()).toMatchObject({
      paused: true,
      nextReprobeAt: new Date(origin.getTime() + 3 * hour).toISOString(),
    });
    expect(reserveConvergenceProviderCall).toHaveBeenCalledTimes(2);
    expect(recordTurnMeasurement).toHaveBeenCalledTimes(2);
  },
);

it("propagates knowledge_authority_unavailable from a re-probe instead of selecting a fallback", async () => {
  const f = await fixture("codex");
  await f.installFallback();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  const failure = Object.assign(new Error("re-probe authority denied"), {
    code: "knowledge_authority_unavailable",
  });
  vi.mocked(createNoCapabilityProviderJsonRunner).mockRejectedValue(failure);
  await expect(f.run(["codex", "claude"])).rejects.toBe(failure);
  expect(probeProviderCli).toHaveBeenCalledTimes(1);
  expect((await f.state()).paused).toBe(true);
});

it("skips every provider a spent probe budget denies, with no native re-probe and no failure", async () => {
  // pli_18ec77f7: a spent admission-probe budget leaves the providers unprobed until its window
  // closes; resolution admits none instead of failing the cycle that asked.
  const f = await fixture("codex");
  await f.installFallback();
  vi.setSystemTime(new Date(origin.getTime() + hour));
  vi.mocked(reserveConvergenceProviderCall).mockRejectedValue(
    Object.assign(new Error("budget denied"), { code: "normalization_budget_exceeded" }),
  );
  const spent = await f.run(["codex", "claude"]);
  expect(spent.selected).toBeNull();
  // pli_91e2319f: each refused candidate names the spent budget, not a bare pause.
  expect(spent.projection.providers.map((cli) => [cli.provider, cli.reason])).toEqual([
    ["codex", "probe_budget_spent"],
    ["claude", "probe_budget_spent"],
  ]);
  expect(reserveConvergenceProviderCall).toHaveBeenCalledTimes(2);
  expect(createNoCapabilityProviderJsonRunner).not.toHaveBeenCalled();
  expect(probeProviderCli).toHaveBeenCalledTimes(1);
  // A refused re-probe made no call, so the pause's backoff stays where it was.
  expect(await f.state()).toMatchObject({
    paused: true,
    nextReprobeAt: new Date(origin.getTime() + hour).toISOString(),
  });
});

it("gives a refused re-probe back only to the pause that claimed it, never to one set again since (Orin N3, #1883)", async () => {
  const f = await fixture();
  // The first re-probe fails, so the pause carries one attempt and its next re-probe is at +3h.
  vi.mocked(probeProviderCli).mockResolvedValue({
    admitted: false,
    reason: "probe_timed_out",
    exposedTools: [],
  });
  vi.setSystemTime(new Date(origin.getTime() + hour));
  expect((await f.run()).selected).toBeNull();
  expect(await f.state()).toMatchObject({
    paused: true,
    nextReprobeAt: new Date(origin.getTime() + 3 * hour).toISOString(),
  });

  // The second re-probe claims that pause; before the budget refuses it, the pause is lifted by a
  // native success and a new failure sets a fresh pause with no attempts of its own.
  vi.setSystemTime(new Date(origin.getTime() + 3 * hour));
  vi.mocked(reserveConvergenceProviderCall).mockImplementation(async () => {
    const claimed = await f.state();
    expect(
      await settleKnowledgeProviderProbe({
        provider: f.provider,
        directory: f.directory,
        priorObservationHash: claimed.observationHash,
        priorObservedAt: claimed.observedAt,
        observationHash: sha256("lifted"),
      }),
    ).toBe(true);
    await f.pause("set again");
    throw Object.assign(new Error("budget denied"), { code: "normalization_budget_exceeded" });
  });
  expect((await f.run()).selected).toBeNull();
  // One reservation for each re-probe; only the first reached the provider.
  expect(reserveConvergenceProviderCall).toHaveBeenCalledTimes(2);
  expect(probeProviderCli).toHaveBeenCalledTimes(1);

  // The new pause keeps zero attempts and no re-probe of its own, the only state whose next
  // re-probe is one hour after it was set; the refused claim's old backoff would name +3h.
  expect(await f.state()).toMatchObject({
    paused: true,
    observationHash: sha256("set again"),
    nextReprobeAt: new Date(origin.getTime() + 4 * hour).toISOString(),
  });
});

describe("an agent's answer after the refusal (ADR-1082)", () => {
  const after = (milliseconds: number) => new Date(origin.getTime() + milliseconds);
  const answer = (f: Awaited<ReturnType<typeof fixture>>, milliseconds: number) =>
    recordKnowledgeProviderAnswer({
      provider: f.provider,
      directory: f.directory,
      answeredAt: after(milliseconds),
    });

  it.each(["claude", "codex"] as const)("makes %s due a minute after the refusal", async (name) => {
    const f = await fixture(name);
    expect(await answer(f, 1)).toBe(true);
    expect(await f.state()).toMatchObject({
      paused: true,
      nextReprobeAt: after(minute).toISOString(),
    });
  });

  it("tries again at that minute, and the native answer clears the pause", async () => {
    const f = await fixture();
    await answer(f, 1);
    vi.setSystemTime(after(minute - 1));
    expect((await f.run()).selected).toBeNull();
    expect(probeProviderCli).not.toHaveBeenCalled();
    vi.setSystemTime(after(minute));
    expect((await f.run()).selected?.provider).toBe("claude");
    expect(await f.state()).toMatchObject({ paused: false });
  });

  it("keeps the hour for an answer that is not after the refusal", async () => {
    const f = await fixture();
    expect(await answer(f, 0)).toBe(false);
    expect(await f.state()).toMatchObject({ nextReprobeAt: after(hour).toISOString() });
  });

  const refuse = () =>
    vi.mocked(probeProviderCli).mockResolvedValue({
      admitted: false,
      reason: "probe_failed",
      exposedTools: [],
    });

  it("brings three tries forward, and puts no hourly one off, while the provider refuses", async () => {
    const f = await fixture();
    refuse();
    // Answers go on all the while: at 1, 3, and 7 minutes they bring a try, then only the hours do.
    const due = [minute, 3 * minute, 7 * minute, hour, 3 * hour, 7 * hour, 15 * hour, 31 * hour];
    let refusedAt = 0;
    for (const [tried, at] of due.entries()) {
      expect(await answer(f, refusedAt + 1)).toBe(tried < 3);
      // Only the first answer after a refusal is written.
      expect(await answer(f, refusedAt + 2)).toBe(false);
      expect(await f.state()).toMatchObject({ nextReprobeAt: after(at).toISOString() });
      vi.setSystemTime(after(at - 1));
      await f.run();
      expect(probeProviderCli).toHaveBeenCalledTimes(tried);
      vi.setSystemTime(after(at));
      await f.run();
      expect(probeProviderCli).toHaveBeenCalledTimes(tried + 1);
      refusedAt = at;
    }
  });

  it("keeps the count over a newer failure, and starts again after the provider came back", async () => {
    const f = await fixture();
    refuse();
    for (const at of [1, 3, 7]) {
      vi.setSystemTime(after(at * minute - 1));
      await answer(f, at * minute - 1);
      vi.setSystemTime(after(at * minute));
      await f.run();
    }
    await f.pause("newer failure");
    expect(await answer(f, 8 * minute)).toBe(false);
    const { observationHash, observedAt } = await f.state();
    await settleKnowledgeProviderProbe({
      provider: f.provider,
      directory: f.directory,
      priorObservationHash: observationHash,
      priorObservedAt: observedAt,
      observationHash: sha256("came back"),
    });
    await f.pause("a new limit");
    expect(await answer(f, 8 * minute)).toBe(true);
    expect(await f.state()).toMatchObject({ nextReprobeAt: after(8 * minute).toISOString() });
  });

  it("gives back a try the spent budget refused, on the schedule it came from", async () => {
    const f = await fixture();
    await answer(f, 1);
    vi.setSystemTime(after(minute));
    vi.mocked(reserveConvergenceProviderCall).mockRejectedValue(
      Object.assign(new Error("budget denied"), { code: "normalization_budget_exceeded" }),
    );
    expect((await f.run()).selected).toBeNull();
    expect(probeProviderCli).not.toHaveBeenCalled();
    expect(await f.state()).toMatchObject({ nextReprobeAt: after(minute).toISOString() });
  });

  it("throws while another process holds the whole store, so the turn can record it", async () => {
    const f = await fixture();
    const db = openSqliteDatabase(resolve(f.directory, ADMISSION_DATABASE_NAME), {
      busyTimeoutMs: 0,
    });
    try {
      db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
      await expect(answer(f, 1)).rejects.toThrow(/locked/u);
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
    expect(await answer(f, 1)).toBe(true);
  });

  it("is due at once when the first answer comes long after the refusal", async () => {
    const f = await fixture();
    vi.setSystemTime(after(20 * minute));
    expect((await f.run()).selected).toBeNull();
    expect(await answer(f, 20 * minute)).toBe(true);
    expect((await f.run()).selected?.provider).toBe("claude");
  });

  it("leaves a pause with a known end, and a provider that is not paused, as they are", async () => {
    const f = await fixture();
    await f.pause("known", after(5 * hour).toISOString());
    expect(await answer(f, minute)).toBe(false);
    expect(await f.state()).toMatchObject({ paused: true, nextReprobeAt: null });
    expect(
      await recordKnowledgeProviderAnswer({
        provider: "codex",
        directory: f.directory,
        answeredAt: after(minute),
      }),
    ).toBe(false);
  });

  it("creates no admission store where there is none", async () => {
    const f = await fixture();
    const directory = resolve(f.directory, "absent");
    const input = { provider: "claude", directory, answeredAt: after(minute) } as const;
    expect(await recordKnowledgeProviderAnswer(input)).toBe(false);
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
    // A store it cannot reach is not an absent one: a file stands where the directory should be.
    const blocked = { ...input, directory: resolve(f.directory, ADMISSION_DATABASE_NAME) };
    await expect(recordKnowledgeProviderAnswer(blocked)).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});
