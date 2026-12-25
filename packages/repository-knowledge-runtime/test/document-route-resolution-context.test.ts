import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import type { ProviderCliProbeResult } from "@lervo/repository-knowledge-compiler";

import { assertConvergenceDelegation, loadConvergenceDelegation } from "../src/delegation.js";
import { inspectDocumentRouteResolutionContext } from "../src/document-route-resolution-context.js";
import { writePrivateJsonFile } from "../src/private-state-file.js";
import { pauseKnowledgeProvider } from "../src/provider-admission.js";
import { resolveAdmittedProviderCli } from "../src/provider-cli-admission.js";
import { runProviderCliCommand } from "../src/provider-cli-command.js";
import {
  PROVIDER_CLI_LOOKUP,
  type ProviderCliDetectionPorts,
} from "../src/provider-cli-detection.js";
import { identifyProviderCli } from "../src/provider-cli-identity.js";
import { providerCliCacheDirectory, writeProviderCliCache } from "../src/provider-cli-store.js";

vi.mock("../src/delegation.js", () => ({
  assertConvergenceDelegation: vi.fn(),
  loadConvergenceDelegation: vi.fn(),
}));

const LATER = "2026-12-24T01:00:00.000Z";
const PROBED_AT = "2026-12-24T00:00:00.000Z";
const VERSION = { status: "completed", stdout: "2.1.308 (Claude Code)" } as const;
const NO_VERSION = { status: "completed", stdout: "" } as const;
const NO_ANSWER = { status: "timed_out", stdout: "" } as const;
type VersionAnswer = Awaited<ReturnType<ProviderCliDetectionPorts["command"]>>;
let home: string;
let executable: string;
const probe = vi.fn<() => Promise<ProviderCliProbeResult>>();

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
  (
    await inspectDocumentRouteResolutionContext({
      repositoryRoot: home,
      admissionDirectory: home,
      home,
    })
  ).providerAvailable;

/** The host's own admission, with a login shell that finds only `found` under `loginPath`. */
async function admit(
  found: string | null,
  now: string,
  loginPath = "/usr/bin:/bin",
  version: VersionAnswer | (() => Promise<VersionAnswer>) = VERSION,
) {
  const ports: ProviderCliDetectionPorts = {
    home,
    shell: "/bin/sh",
    prefixes: [],
    command: async (_executable, args) =>
      args.includes(PROVIDER_CLI_LOOKUP)
        ? {
            status: "completed",
            stdout: `\0${loginPath}\0${found === null ? "" : `${found}\n`}`,
          }
        : typeof version === "function"
          ? version()
          : version,
  };
  const { selected } = await resolveAdmittedProviderCli({
    storage: {
      paths: { repositoryRoot: home },
      manifest: { projectId: "prj_route_context" },
      writableEventSchemaVersion: 4,
      events: { get: () => null, append: () => undefined },
    } as unknown as ProjectStorage,
    preferred: "claude",
    allowed: ["claude"],
    directory: resolve(home, "provider-clis"),
    ports,
    probe,
    now: new Date(now),
  });
  return selected;
}

beforeEach(async () => {
  home = await mkdtemp(resolve(tmpdir(), "lervo-route-context-"));
  executable = resolve(home, "claude");
  await writeFile(executable, "#!/bin/sh\necho 2.1.308\n", { mode: 0o700 });
  delegate(["claude"]);
  probe.mockReset().mockResolvedValue(admitted);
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

it("follows the admission when the login PATH no longer finds a provider left on disk", async () => {
  expect(await admit(executable, PROBED_AT)).not.toBeNull();
  expect(await available()).toBe(true);

  expect(await admit(null, LATER)).toBeNull();
  expect(await available()).toBe(false);
});

it("counts a provider the login PATH does not find but the owner's override names", async () => {
  await writePrivateJsonFile(resolve(home, ".lervo/provider-clis.json"), {
    schemaVersion: 1,
    executables: { claude: executable },
  });
  expect(await admit(null, PROBED_AT)).not.toBeNull();
  expect(await available()).toBe(true);
});

it("does not count an admission from another login PATH once the current one is rejected", async () => {
  expect(await admit(executable, PROBED_AT)).not.toBeNull();
  probe.mockResolvedValue({
    admitted: false,
    reason: "capabilities_exposed",
    exposedTools: ["exec"],
  });
  expect(await admit(executable, LATER, "/bin")).toBeNull();
  expect(await available()).toBe(false);
});

it.each([
  ["gives no version", NO_VERSION],
  ["does not finish its version check", NO_ANSWER],
])("stops counting an admitted provider replaced in place by a file that %s", async (_, answer) => {
  expect(await admit(executable, PROBED_AT)).not.toBeNull();
  await writeFile(executable, "replaced", { mode: 0o700 });

  expect(await admit(executable, LATER, undefined, answer)).toBeNull();
  expect(await available()).toBe(false);
});

it("stops counting an admitted provider whose file changes again during its version check", async () => {
  expect(await admit(executable, PROBED_AT)).not.toBeNull();
  await writeFile(executable, "replaced", { mode: 0o700 });
  const changesMeanwhile = async () => {
    await writeFile(executable, "replaced again", { mode: 0o700 });
    return VERSION;
  };

  expect(await admit(executable, LATER, undefined, changesMeanwhile)).toBeNull();
  expect(await available()).toBe(false);
});

it("keeps counting an unchanged provider whose version check did not finish once", async () => {
  expect(await admit(executable, PROBED_AT)).not.toBeNull();
  await utimes(executable, 1, 1);

  expect(await admit(executable, LATER, undefined, NO_ANSWER)).toBeNull();
  expect(await available()).toBe(true);
  expect(await admit(executable, LATER)).not.toBeNull();
  expect(probe).toHaveBeenCalledTimes(1);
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
