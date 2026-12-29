import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectStorage } from "@lervo/project-storage";
import { probeProviderCli } from "@lervo/repository-knowledge-compiler";
import { sha256 } from "@lervo/repository-knowledge";
import type { OutboxStore } from "@lervo/storage-contract";
import {
  knowledgeProviderAdmissionState,
  pauseKnowledgeProvider,
} from "../src/provider-admission.js";
import { reserveConvergenceProviderCall } from "../src/provider-budget.js";
import { recordKnowledgeProviderAnswer } from "../src/provider-pause-answer.js";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
import {
  PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS,
  probeBackgroundProviderCli,
} from "../src/provider-cli-probe-budget.js";
import { readProviderCliProjection } from "../src/provider-cli-projection.js";
import { providerCliFindings } from "../src/provider-cli-findings.js";
import { readProviderCliCache } from "../src/provider-cli-store.js";

vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<typeof import("@lervo/repository-knowledge-compiler")>()),
  probeProviderCli: vi.fn(),
}));
vi.mock("@lervo/execution-contract", async (original) => ({
  ...(await original<typeof import("@lervo/execution-contract")>()),
  recordTurnMeasurement: vi.fn(),
}));

const roots: string[] = [];
const origin = new Date("2026-12-16T00:00:00.000Z");
const hour = 60 * 60_000;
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

/** The real admission-probe budget under resolution, with a Claude CLI whose probe keeps failing. */
async function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(origin);
  const home = await mkdtemp(resolve(tmpdir(), "lervo-probe-window-"));
  roots.push(home);
  await mkdir(resolve(home, ".local/bin"), { recursive: true });
  await writeFile(resolve(home, ".local/bin/claude"), "installed native fixture", { mode: 0o700 });
  const directory = resolve(home, "admission");
  const storage = {
    paths: { repositoryRoot: home },
    manifest: { projectId: "prj_probe_window" },
    writableEventSchemaVersion: 4,
    events: { get: () => null, append: vi.fn() },
  } as unknown as ProjectStorage;
  vi.mocked(probeProviderCli).mockImplementation(async (request) => {
    await request.observeUsage?.(usage);
    return { admitted: false, reason: "probe_failed", exposedTools: [] };
  });
  const run = () =>
    resolveAdmittedProviderCli({
      storage,
      preferred: "claude",
      allowed: ["claude"],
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
  return { home, directory, run };
}

it("ends resolution with no admitted provider once the probe batch is spent, and reopens it after its window (pli_18ec77f7)", async () => {
  const f = await fixture();
  // Each failed probe is retried after its backoff, at most an hour, and spends one paid call.
  for (let probe = 0; probe < 8; probe += 1) {
    vi.setSystemTime(new Date(origin.getTime() + probe * hour));
    expect((await f.run()).selected).toBeNull();
  }
  expect(probeProviderCli).toHaveBeenCalledTimes(8);

  // The ninth retry finds the batch spent: no native probe, no failure, and a waiting projection.
  vi.setSystemTime(new Date(origin.getTime() + 8 * hour));
  expect((await f.run()).selected).toBeNull();
  expect(probeProviderCli).toHaveBeenCalledTimes(8);
  const spent = await readProviderCliProjection(f.home);
  expect(spent).toMatchObject({ waiting: true });
  // pli_91e2319f: the skip names the spent budget in the projection and in its own finding.
  expect(spent?.providers).toEqual([
    expect.objectContaining({ provider: "claude", admitted: false, reason: "probe_budget_spent" }),
  ]);
  const version = spent?.providers[0]?.version;
  expect(
    providerCliFindings(spent).filter((finding) => finding.code === "provider_not_admitted"),
  ).toEqual([
    expect.objectContaining({ detail: `claude:${version}:probe_budget_spent` }),
    expect.objectContaining({ detail: `claude:${version}:probe_budget_spent` }),
  ]);
  // The skipped provider keeps its cached failures, so its retry backoff holds.
  expect((await readProviderCliCache(resolve(f.home, "cache")))?.entries).toEqual([
    expect.objectContaining({ failures: 8, result: expect.objectContaining({ admitted: false }) }),
  ]);

  // The window opened at the first reservation; once it closes the next retry may spend again.
  vi.mocked(probeProviderCli).mockImplementation(async (request) => {
    await request.observeUsage?.(usage);
    return { admitted: true, probeResultHash: sha256("passed") };
  });
  vi.setSystemTime(new Date(origin.getTime() + PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS - 1));
  expect((await f.run()).selected).toBeNull();
  expect(probeProviderCli).toHaveBeenCalledTimes(8);
  vi.setSystemTime(new Date(origin.getTime() + PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS));
  expect((await f.run()).selected?.provider).toBe("claude");
  expect(probeProviderCli).toHaveBeenCalledTimes(9);
});

it("leaves a paused provider's re-probe backoff as it was while the spent batch refuses it (pli_ea91861f)", async () => {
  const f = await fixture();
  const delegationHash = sha256("delegation");
  for (let call = 0; call < 8; call += 1)
    await reserveConvergenceProviderCall({
      repositoryRoot: f.home,
      events: { get: () => null } as unknown as OutboxStore,
      obligationId: delegationHash,
      batchId: `provider-cli-admission:${delegationHash}`,
      maximumCalls: 8,
      windowMs: PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS,
    });
  await pauseKnowledgeProvider({
    provider: "claude",
    directory: f.directory,
    reason: "quota",
    resetAt: null,
    observationHash: sha256("quota"),
  });
  const due = new Date(origin.getTime() + hour).toISOString();
  const state = () =>
    knowledgeProviderAdmissionState({ provider: "claude", directory: f.directory });
  expect(await state()).toMatchObject({ paused: true, nextReprobeAt: due });
  vi.mocked(probeProviderCli).mockImplementation(async (request) => {
    await request.observeUsage?.(usage);
    return { admitted: true, probeResultHash: sha256("passed") };
  });

  // Every hourly re-probe the batch refuses made no call, so none of them lengthens the backoff.
  for (let elapsed = hour; elapsed < PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS; elapsed += hour) {
    vi.setSystemTime(new Date(origin.getTime() + elapsed));
    expect((await f.run()).selected).toBeNull();
    expect(await state()).toMatchObject({ paused: true, nextReprobeAt: due });
  }
  expect(probeProviderCli).not.toHaveBeenCalled();

  // The first cycle after the window closes probes, and the provider is back.
  vi.setSystemTime(new Date(origin.getTime() + PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS));
  expect((await f.run()).selected?.provider).toBe("claude");
  expect(probeProviderCli).toHaveBeenCalledTimes(1);
  expect(await state()).toMatchObject({ paused: false });
});

it.each([
  // The limit ends within minutes: the answers bring background work back with the agents.
  { limitHours: 0.05, backHours: 5 / 60, probes: 1 },
  // Only background's account is limited: it is back when the hourly schedule alone would be.
  { limitHours: 5, backHours: 7, probes: 6 },
  { limitHours: 12, backHours: 15, probes: 7 },
])(
  "keeps the probe budget for the hourly tries while agents answer through a $limitHours h limit (ADR-1082)",
  async ({ limitHours, backHours, probes }) => {
    const f = await fixture();
    const provider = "claude" as const;
    const ends = origin.getTime() + limitHours * hour;
    vi.mocked(probeProviderCli).mockImplementation(async (request) => {
      await request.observeUsage?.(usage);
      return Date.now() >= ends
        ? { admitted: true, probeResultHash: sha256("passed") }
        : { admitted: false, reason: "probe_failed", exposedTools: [] };
    });
    await pauseKnowledgeProvider({
      provider,
      directory: f.directory,
      reason: "quota",
      resetAt: null,
      observationHash: sha256("quota"),
    });
    // A paused project looks for a provider every five minutes, and an agent answers in between.
    const look = 5 * 60_000;
    let elapsed = 0;
    let selected = null;
    while (selected === null && elapsed < 24 * hour) {
      elapsed += look;
      vi.setSystemTime(new Date(origin.getTime() + elapsed));
      const answeredAt = new Date(origin.getTime() + elapsed - look / 2);
      await recordKnowledgeProviderAnswer({ provider, directory: f.directory, answeredAt });
      ({ selected } = await f.run());
    }
    expect(elapsed / hour).toBeCloseTo(backHours);
    expect(probeProviderCli).toHaveBeenCalledTimes(probes);
  },
);
