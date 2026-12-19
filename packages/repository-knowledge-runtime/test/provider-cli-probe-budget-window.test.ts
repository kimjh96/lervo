import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectStorage } from "@lervo/project-storage";
import { probeProviderCli } from "@lervo/repository-knowledge-compiler";
import { sha256 } from "@lervo/repository-knowledge";
import { knowledgeProviderAdmissionState } from "../src/provider-admission.js";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
import {
  PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS,
  probeBackgroundProviderCli,
} from "../src/provider-cli-probe-budget.js";
import { readProviderCliProjection } from "../src/provider-cli-projection.js";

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
  return { home, run };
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
  expect(await readProviderCliProjection(f.home)).toMatchObject({ waiting: true });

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
