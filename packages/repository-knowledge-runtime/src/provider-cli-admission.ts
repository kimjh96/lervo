import type { ProjectStorage } from "@lervo/project-storage";
import type { ProviderCliProbeResult } from "@lervo/repository-knowledge-compiler";
import type {
  ProviderCliAdmissionProjection,
  ProviderCliObservation,
  ProviderCliSkipReason,
} from "@lervo/sync-contract";
export type { ProviderCliAdmissionProjection } from "@lervo/sync-contract";
import {
  defaultProviderCliDetectionPorts,
  detectProviderCliPaths,
  type BackgroundProvider,
  type ProviderCliDetectionPorts,
  type ProviderCliIdentity,
} from "./provider-cli-detection.js";
import {
  PROVIDER_CLI_REFRESH_MS,
  providerCliDetectionUse,
} from "./provider-cli-detection-schedule.js";
import {
  observeProviderCli,
  type ProviderCliIdentification,
  type UnidentifiedProviderCli,
} from "./provider-cli-identity.js";
import {
  providerCliCacheDirectory,
  providerCliCandidatePaths,
  readProviderCliCache,
  readProviderCliOverrides,
} from "./provider-cli-store.js";
import { providerCliProjection, recordProviderCliProjection } from "./provider-cli-projection.js";
export { PROVIDER_CLI_STATE_PATH } from "./provider-cli-projection.js";
import {
  retainedProviderCliCache,
  writeProviderCliCache,
  type ProviderCliCache,
} from "./provider-cli-store.js";
import { recordProviderCliAdmission } from "./provider-cli-events.js";
import { withProviderCliCacheLock } from "./provider-cli-cache-lock.js";
import { probeOnce } from "./provider-cli-probe-guard.js";
import type { KnowledgeProviderAdmissionState } from "./provider-admission.js";
import { providerCliProbeSkipReason } from "./provider-cli-probe-failure.js";

export interface ResolveProviderCliInput {
  storage: ProjectStorage;
  preferred: BackgroundProvider;
  allowed: readonly BackgroundProvider[];
  executable?: string;
  directory?: string;
  hostLabel?: string;
  ports?: ProviderCliDetectionPorts;
  admissionMode?: "probe" | "cached";
  probe?: (identity: ProviderCliIdentity) => Promise<ProviderCliProbeResult>;
  providerPaused?: (
    provider: BackgroundProvider,
  ) => Promise<boolean | KnowledgeProviderAdmissionState>;
  now?: Date;
}

/**
 * How long a caller waits while another process resolves a provider. ADR-1171 holds the measured
 * holds it was chosen from.
 */
export const PROVIDER_CLI_RESOLUTION_WAIT_MS = 30_000;

/** Cached observers cannot enter the writer's lock or probe path. */
export async function resolveAdmittedProviderCli(
  input: ResolveProviderCliInput,
): Promise<{ selected: ProviderCliIdentity | null; projection: ProviderCliAdmissionProjection }> {
  if (input.admissionMode === "cached") return admitProviderCli(input);
  const directory =
    input.directory ??
    providerCliCacheDirectory((input.ports ?? defaultProviderCliDetectionPorts()).home);
  return withProviderCliCacheLock(directory, () => admitProviderCli({ ...input, directory }), {
    waitMs: PROVIDER_CLI_RESOLUTION_WAIT_MS,
  });
}

/**
 * A probe result holds only while the executable it probed is still the one identified. A re-check
 * whose version command failed or timed out, or that threw, observed nothing, so it is unfinished;
 * one that finished and saw another identity or no identifiable executable is `identity_changed`.
 */
async function recheckedProbeResult(
  identity: ProviderCliIdentity,
  result: ProviderCliProbeResult,
  ports: ProviderCliDetectionPorts,
  environment: NodeJS.ProcessEnv,
): Promise<ProviderCliProbeResult> {
  const after = await observeProviderCli(
    identity.provider,
    identity.executable,
    ports,
    environment,
    identity,
  ).catch((): ProviderCliIdentification => ({ outcome: "unfinished" }));
  if (after.outcome === "identified" && after.identity.identityHash === identity.identityHash)
    return result;
  return {
    admitted: false,
    reason: after.outcome === "unfinished" ? "identity_check_unfinished" : "identity_changed",
    exposedTools: [],
  };
}

/** A detected candidate this resolution did not probe, named by why it did not. */
function skippedObservation(
  identity: ProviderCliIdentity,
  reason: ProviderCliSkipReason,
): ProviderCliObservation {
  const { provider, version, executableHash } = identity;
  return { provider, version, executableHash, admitted: false, reason, exposedTools: [] };
}

/** Why an unpaused candidate with no cached result was not probed. */
function unprobed(
  input: ResolveProviderCliInput,
  provider: BackgroundProvider,
): ProviderCliSkipReason {
  if (!input.allowed.includes(provider)) return "outside_delegation";
  return input.admissionMode === "cached" ? "cached_observer" : "earlier_candidate_admitted";
}

/** Whether a rejected probe has waited out its backoff; exposed capabilities are not probed again. */
function rejectedProbeIsDue(cached: ProviderCliCache["entries"][number], now: Date): boolean {
  return (
    !cached.result.admitted &&
    cached.result.reason !== "capabilities_exposed" &&
    now.getTime() - Date.parse(cached.probedAt) >=
      Math.min(60 * 60_000, PROVIDER_CLI_REFRESH_MS * 2 ** Math.max(0, cached.failures - 1))
  );
}

/** Whether a pause with no known end has waited long enough to try the provider once more. */
function reprobeIsDue(
  pause: boolean | KnowledgeProviderAdmissionState | undefined,
  now: Date,
): boolean {
  return (
    typeof pause === "object" &&
    pause.paused &&
    pause.resetAt === null &&
    pause.nextReprobeAt !== null &&
    Date.parse(pause.nextReprobeAt) <= now.getTime()
  );
}

type ProviderCliDetection = Pick<
  ProviderCliCache,
  "detectedAt" | "paths" | "environment" | "detectionFailure" | "interactiveLogin"
>;

/** ADR-1009: looks for the CLIs again only when the last detection no longer serves this caller. */
async function admitProviderCli(input: ResolveProviderCliInput) {
  const ports = input.ports ?? defaultProviderCliDetectionPorts();
  const now = input.now ?? new Date();
  const directory = input.directory ?? providerCliCacheDirectory(ports.home);
  const caller = { ...input, ports, now, directory };
  const last = await readProviderCliCache(directory);
  const use = last === null ? "none" : providerCliDetectionUse(last, now);
  if (last !== null && use !== "none") {
    const admission = await admitDetectedProviderCli(caller, last, last);
    if (use === "any" || admission.selected !== null) return admission;
  }
  const { failure, ...found } = await detectProviderCliPaths(ports);
  // Read again: the resolution above may have written what its probes answered.
  return admitDetectedProviderCli(caller, await readProviderCliCache(directory), {
    ...found,
    detectionFailure: failure,
    detectedAt: now.toISOString(),
  });
}

/** Selects a CLI among what `detected` names, and records what it saw. */
async function admitDetectedProviderCli(
  input: ResolveProviderCliInput &
    Required<Pick<ResolveProviderCliInput, "ports" | "now" | "directory">>,
  prior: ProviderCliCache | null,
  detected: ProviderCliDetection,
) {
  const { ports, now, directory } = input;
  const overrides = await readProviderCliOverrides(ports.home);
  if (input.executable !== undefined) overrides[input.preferred] = input.executable;
  const order = [
    ...new Set([input.preferred, ...input.allowed, "codex" as const, "claude" as const]),
  ];
  const identified = new Set<string>();
  const entries: ProviderCliCache["entries"] = [];
  const identities: ProviderCliIdentity[] = [];
  const unidentified: UnidentifiedProviderCli[] = [];
  const observations: ProviderCliObservation[] = [];
  let selected: ProviderCliIdentity | null = null;
  for (const provider of order) {
    const pause = await input.providerPaused?.(provider);
    let paused = typeof pause === "boolean" ? pause : pause?.paused === true;
    // A refused probe pauses the provider's remaining paths for the reason that refused it.
    let pausedBy: ProviderCliSkipReason = "provider_paused";
    const reprobe =
      reprobeIsDue(pause, now) &&
      input.admissionMode !== "cached" &&
      selected === null &&
      input.allowed.includes(provider);
    if (reprobe) paused = false;
    for (const path of providerCliCandidatePaths(provider, overrides, detected.paths)) {
      const previous = prior?.identities.find(
        (identity) => identity.provider === provider && identity.executable === path,
      );
      const observed: ProviderCliIdentification = await observeProviderCli(
        provider,
        path,
        ports,
        detected.environment,
        previous,
        selected === null && input.allowed.includes(provider) && !paused
          ? "refresh_dispatch"
          : "reuse_detection",
      ).catch(() => ({ outcome: "unfinished" }));
      if (observed.outcome !== "identified") {
        if (observed.file !== undefined) unidentified.push(observed.file);
        continue;
      }
      const identity: ProviderCliIdentity = observed.identity;
      if (identified.has(identity.identityHash)) continue;
      identified.add(identity.identityHash);
      identities.push(identity);
      const cached = prior?.entries.find((entry) => entry.identityHash === identity.identityHash);
      if (
        paused ||
        (cached === undefined &&
          (!input.allowed.includes(provider) ||
            input.admissionMode === "cached" ||
            selected !== null))
      ) {
        if (cached !== undefined) entries.push(cached);
        observations.push(
          skippedObservation(identity, paused ? pausedBy : unprobed(input, provider)),
        );
        continue;
      }
      const retry =
        input.admissionMode !== "cached" &&
        selected === null &&
        input.allowed.includes(provider) &&
        cached !== undefined &&
        rejectedProbeIsDue(cached, now);
      let entry = cached;
      const capabilityRejected =
        cached !== undefined &&
        !cached.result.admitted &&
        cached.result.reason === "capabilities_exposed";
      // Looking again in the same resolution does not probe a paused provider a second time.
      const reprobed = cached?.probedAt === now.toISOString();
      if (
        cached === undefined ||
        retry ||
        (reprobe && !reprobed && selected === null && !capabilityRejected)
      ) {
        let result: ProviderCliProbeResult;
        try {
          result = await probeOnce(identity, input.probe);
        } catch (error) {
          const skipped = providerCliProbeSkipReason(error);
          if (skipped === null) throw error;
          paused = true;
          pausedBy = skipped;
          if (cached !== undefined) entries.push(cached);
          observations.push(skippedObservation(identity, skipped));
          continue;
        }
        entry = {
          identityHash: identity.identityHash,
          result: await recheckedProbeResult(identity, result, ports, detected.environment),
          probedAt: now.toISOString(),
          failures: Math.min(32, (cached?.failures ?? 0) + 1),
        };
      }
      if (entry === undefined) continue;
      if (entry.result.admitted) {
        entry = { ...entry, failures: 0 };
        if (selected === null && input.allowed.includes(provider)) selected = identity;
      }
      entries.push(entry);
      observations.push({
        provider,
        version: identity.version,
        executableHash: identity.executableHash,
        admitted: entry.result.admitted,
        reason: entry.result.admitted ? null : entry.result.reason,
        exposedTools: entry.result.admitted ? [] : entry.result.exposedTools,
      });
      if (input.admissionMode !== "cached")
        recordProviderCliAdmission(
          input.storage,
          { ...entry, identity },
          input.hostLabel ?? (process.platform === "darwin" ? "macos" : "linux"),
        );
    }
  }
  if (input.admissionMode !== "cached")
    await writeProviderCliCache(directory, {
      schemaVersion: 3,
      environment: detected.environment,
      detectedAt: detected.detectedAt,
      paths: detected.paths,
      detectionFailure: detected.detectionFailure,
      interactiveLogin: detected.interactiveLogin === true,
      ...retainedProviderCliCache(prior, { identities, entries, unidentified }),
    });
  const projection = await providerCliProjection(
    input.storage.paths.repositoryRoot,
    now,
    detected.detectionFailure,
    observations,
    selected === null,
  );
  if (input.admissionMode !== "cached")
    await recordProviderCliProjection(input.storage.paths.repositoryRoot, projection);
  return { selected, projection };
}
