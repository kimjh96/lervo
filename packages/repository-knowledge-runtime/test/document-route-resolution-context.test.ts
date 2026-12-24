import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sha256 } from "@lervo/repository-knowledge";
import type { ProviderCliProbeResult } from "@lervo/repository-knowledge-compiler";

import { assertConvergenceDelegation, loadConvergenceDelegation } from "../src/delegation.js";
import { inspectDocumentRouteResolutionContext } from "../src/document-route-resolution-context.js";
import { pauseKnowledgeProvider } from "../src/provider-admission.js";
import { runProviderCliCommand } from "../src/provider-cli-command.js";
import { identifyProviderCli } from "../src/provider-cli-identity.js";
import { providerCliCacheDirectory, writeProviderCliCache } from "../src/provider-cli-store.js";

vi.mock("../src/delegation.js", () => ({
  assertConvergenceDelegation: vi.fn(),
  loadConvergenceDelegation: vi.fn(),
}));

const PROBED_AT = "2026-12-24T00:00:00.000Z";
let home: string;
let executable: string;

function delegate(providers: readonly string[]): void {
  const loaded = {
    contentHash: sha256("delegation"),
    delegation: {
      state: "active",
      projectId: "prj_route_context",
      expiresAt: "2099-01-01T00:00:00Z",
      providers,
      resourceCeilings: { maximumProviderCalls: 8 },
    },
  } as unknown as NonNullable<Awaited<ReturnType<typeof loadConvergenceDelegation>>>;
  vi.mocked(loadConvergenceDelegation).mockResolvedValue(loaded);
  vi.mocked(assertConvergenceDelegation).mockResolvedValue(loaded.delegation);
}

/** What the host's admission leaves behind after it probed the installed `claude`. */
async function recordProbe(result: ProviderCliProbeResult): Promise<void> {
  const environment = { HOME: home, SHELL: "/bin/sh", PATH: "/usr/bin:/bin" };
  const ports = { home, shell: "/bin/sh", command: runProviderCliCommand };
  const identity = (await identifyProviderCli("claude", executable, ports, environment))!;
  await writeProviderCliCache(resolve(home, "provider-clis"), {
    schemaVersion: 3,
    environment,
    detectedAt: PROBED_AT,
    paths: { codex: [], claude: [executable] },
    detectionFailure: null,
    identities: [identity],
    entries: [{ identityHash: identity.identityHash, result, probedAt: PROBED_AT, failures: 0 }],
  });
}

const admitted: ProviderCliProbeResult = { admitted: true, probeResultHash: sha256("no tools") };
const available = async () =>
  (await inspectDocumentRouteResolutionContext({ repositoryRoot: home, admissionDirectory: home }))
    .providerAvailable;

beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-route-context-"));
  executable = resolve(home, "claude");
  await writeFile(executable, "#!/bin/sh\necho 2.1.308\n", { mode: 0o700 });
  delegate(["claude"]);
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

it("promises no background classification on a fresh host whose delegation is all it has", async () => {
  expect(await available()).toBe(false);
});

it("promises it once this host admitted a provider the delegation allows", async () => {
  await recordProbe(admitted);
  expect(await available()).toBe(true);
});

it("does not count a provider whose probe this host rejected", async () => {
  await recordProbe({
    admitted: false,
    reason: "capabilities_exposed",
    exposedTools: ["exec"],
  } as ProviderCliProbeResult);
  expect(await available()).toBe(false);
});

it("does not count an admitted provider that was removed since", async () => {
  await recordProbe(admitted);
  await rm(executable);
  expect(await available()).toBe(false);
});

it("does not count an admitted provider the delegation leaves out", async () => {
  await recordProbe(admitted);
  delegate(["codex"]);
  expect(await available()).toBe(false);
});

it("does not count an admitted provider that is paused", async () => {
  await recordProbe(admitted);
  await pauseKnowledgeProvider({
    provider: "claude",
    reason: "quota",
    observationHash: sha256("quota"),
    resetAt: null,
    directory: home,
  });
  expect(await available()).toBe(false);
});

it("promises nothing without a delegation, whatever this host admitted", async () => {
  await recordProbe(admitted);
  vi.mocked(loadConvergenceDelegation).mockResolvedValue(null);
  expect(await available()).toBe(false);
});

it("reads the cache the host's own admission writes when no directory is named", () => {
  expect(providerCliCacheDirectory("/host/home")).toBe("/host/home/.lervo/state/provider-clis");
});
