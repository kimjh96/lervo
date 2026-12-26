function privateEnvironment(value: unknown): value is NodeJS.ProcessEnv {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const env = value as Record<string, unknown>;
  return (
    Object.keys(env).sort().join() === "HOME,PATH,SHELL" &&
    Object.values(env).every(
      (item) => typeof item === "string" && item.length <= 16384 && !/[\x00-\x1f\x7f]/u.test(item),
    )
  );
}
import {
  providerCliIdentityHash,
  providerCliInvocationEnvironment,
  type UnidentifiedProviderCli,
} from "./provider-cli-identity.js";
import { providerCliExposedTools, providerCliRejectionReasons } from "@lervo/schemas";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ProviderCliProbeResult } from "@lervo/repository-knowledge-compiler";
import {
  defaultProviderCliDetectionPorts,
  executableRealPath,
  type BackgroundProvider,
  type ProviderCliIdentity,
} from "./provider-cli-detection.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/** The most executables one admission looks at, and the cache holds, for one provider. */
const MAXIMUM_CANDIDATE_PATHS = 16;

/** The host's provider CLI cache for one home; the owner's home when none is named. */
export function providerCliCacheDirectory(home = defaultProviderCliDetectionPorts().home): string {
  return resolve(home, ".lervo/state/provider-clis");
}

export interface ProviderCliCache {
  schemaVersion: 3;
  environment: NodeJS.ProcessEnv;
  detectedAt: string;
  paths: Record<BackgroundProvider, string[]>;
  detectionFailure: "login_shell_failed" | "login_shell_timed_out" | null;
  identities: ProviderCliIdentity[];
  entries: {
    identityHash: string;
    result: ProviderCliProbeResult;
    probedAt: string;
    failures: number;
  }[];
}
function validIdentity(identity: ProviderCliIdentity): boolean {
  return (
    identity !== null &&
    typeof identity === "object" &&
    ["codex", "claude"].includes(identity.provider) &&
    typeof identity.executable === "string" &&
    identity.executable.startsWith("/") &&
    typeof identity.version === "string" &&
    /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]{1,40})?$/u.test(identity.version) &&
    /^sha256:[a-f0-9]{64}$/u.test(identity.executableHash) &&
    typeof identity.realPath === "string" &&
    identity.realPath.startsWith("/") &&
    typeof identity.fingerprint === "string" &&
    /^\d+:\d+:\d+:\d+$/u.test(identity.fingerprint) &&
    (identity.versionOutputHash === null ||
      /^sha256:[a-f0-9]{64}$/u.test(identity.versionOutputHash)) &&
    privateEnvironment(identity.environment) &&
    identity.identityHash === providerCliIdentityHash(identity)
  );
}
export async function readProviderCliCache(directory: string): Promise<ProviderCliCache | null> {
  const file = await readPrivateJsonFile(resolve(directory, "current.json"), 512 * 1024);
  if (file.status !== "read") return null;
  const value = file.value as ProviderCliCache | null;
  if (
    value?.schemaVersion !== 3 ||
    !privateEnvironment(value.environment) ||
    !Number.isFinite(Date.parse(value.detectedAt)) ||
    !Array.isArray(value.identities) ||
    value.identities.length > 32 ||
    !value.identities.every(validIdentity) ||
    !Array.isArray(value.entries) ||
    value.entries.length > 32 ||
    ![value.paths?.codex, value.paths?.claude].every(
      (paths) =>
        Array.isArray(paths) &&
        paths.length <= MAXIMUM_CANDIDATE_PATHS &&
        paths.every((path) => typeof path === "string"),
    ) ||
    ![null, "login_shell_failed", "login_shell_timed_out"].includes(value.detectionFailure) ||
    !value.entries.every((entry) => {
      const result = entry?.result;
      return (
        value.identities.some((identity) => identity.identityHash === entry?.identityHash) &&
        Number.isSafeInteger(entry.failures) &&
        entry.failures >= 0 &&
        entry.failures <= 32 &&
        Number.isFinite(Date.parse(entry.probedAt)) &&
        result &&
        (result.admitted === true
          ? /^sha256:[a-f0-9]{64}$/u.test(result.probeResultHash)
          : result.admitted === false &&
            providerCliRejectionReasons.includes(result.reason) &&
            Array.isArray(result.exposedTools) &&
            result.exposedTools.length <= 16 &&
            result.exposedTools.every((name) =>
              providerCliExposedTools.includes(name as (typeof providerCliExposedTools)[number]),
            ))
      );
    })
  )
    return null;
  return value;
}
/**
 * The identities and results a rewrite keeps from the prior cache. One resolution observes only
 * the identities its own detection produced, and the login PATH is part of an identity, so a
 * detection that fell back to another shell sees the same file under another identity. A result
 * for an identity this resolution did not observe still holds for that identity, so it stays until
 * what was read at the same executable shows that the file itself changed, or the bound of 32
 * drops it; the current identities come first. A file that gave no version shows a change as well:
 * other bytes, or, in the identity's own environment, a completed version command without one. A
 * version command that did not finish on the same bytes shows nothing, so the identity stays.
 */
export function retainedProviderCliCache(
  prior: ProviderCliCache | null,
  current: {
    identities: ProviderCliIdentity[];
    entries: ProviderCliCache["entries"];
    unidentified: UnidentifiedProviderCli[];
  },
): { identities: ProviderCliIdentity[]; entries: ProviderCliCache["entries"] } {
  const seen = new Set(current.identities.map((identity) => identity.identityHash));
  const replaced = (identity: ProviderCliIdentity) =>
    current.identities.some(
      (observed) =>
        observed.provider === identity.provider &&
        observed.executable === identity.executable &&
        (observed.realPath !== identity.realPath ||
          observed.executableHash !== identity.executableHash ||
          observed.version !== identity.version),
    ) ||
    current.unidentified.some(
      (file) =>
        file.provider === identity.provider &&
        file.executable === identity.executable &&
        (file.realPath !== identity.realPath ||
          file.executableHash !== identity.executableHash ||
          (file.withoutVersion && isDeepStrictEqual(file.environment, identity.environment))),
    );
  const carried = (prior?.identities ?? []).filter(
    (identity) => !seen.has(identity.identityHash) && !replaced(identity),
  );
  const identities = [...current.identities, ...carried].slice(0, 32);
  const kept = new Set(identities.map((identity) => identity.identityHash));
  const written = new Set(current.entries.map((entry) => entry.identityHash));
  const entries = [
    ...current.entries,
    ...(prior?.entries ?? []).filter(
      (entry) => !written.has(entry.identityHash) && !seen.has(entry.identityHash),
    ),
  ].filter((entry) => kept.has(entry.identityHash));
  return { identities, entries: entries.slice(0, 32) };
}

export function writeProviderCliCache(directory: string, cache: ProviderCliCache): Promise<void> {
  return writePrivateJsonFile(resolve(directory, "current.json"), cache);
}

/** The executables an admission looks at for `provider`: the owner's override, then what it detected. */
export function providerCliCandidatePaths(
  provider: BackgroundProvider,
  overrides: Partial<Record<BackgroundProvider, string>>,
  detected: ProviderCliCache["paths"],
): string[] {
  const override = overrides[provider];
  return [...new Set([...(override === undefined ? [] : [override]), ...detected[provider]])].slice(
    0,
    MAXIMUM_CANDIDATE_PATHS,
  );
}

/**
 * The admitted identities of `provider` that an admission could select from `cache` alone. The cache
 * also keeps results for executables the last detection no longer found, or found under another
 * environment (see `retainedProviderCliCache`); admission selects none of those. Whether the file is
 * still there is for the caller to check.
 */
export function admittedProviderCliCandidates(
  provider: BackgroundProvider,
  cache: ProviderCliCache,
  overrides: Partial<Record<BackgroundProvider, string>>,
): ProviderCliIdentity[] {
  const admitted = new Set(
    cache.entries.filter((entry) => entry.result.admitted).map((entry) => entry.identityHash),
  );
  const candidates = providerCliCandidatePaths(provider, overrides, cache.paths);
  return cache.identities.filter(
    (identity) =>
      identity.provider === provider &&
      admitted.has(identity.identityHash) &&
      candidates.includes(identity.executable) &&
      isDeepStrictEqual(
        identity.environment,
        providerCliInvocationEnvironment(identity.executable, cache.environment),
      ),
  );
}

/**
 * Whether this host's admission would select a CLI of `provider` from what it recorded. It only
 * reads records, so asking starts no shell, no probe, and no provider call.
 */
export async function providerCliAdmittedHere(
  provider: BackgroundProvider,
  directory: string,
  home: string,
): Promise<boolean> {
  const cache = await readProviderCliCache(directory);
  if (cache === null) return false;
  const overrides = await readProviderCliOverrides(home);
  for (const identity of admittedProviderCliCandidates(provider, cache, overrides))
    if ((await executableRealPath(identity.executable)) !== null) return true;
  return false;
}

/** Optional owner override. No provider is installed or copied by Lervo. */
export async function readProviderCliOverrides(
  home: string,
): Promise<Partial<Record<BackgroundProvider, string>>> {
  const file = await readPrivateJsonFile(resolve(home, ".lervo/provider-clis.json"), 8 * 1024);
  if (file.status === "absent") return {};
  const value =
    file.status === "read"
      ? (file.value as { schemaVersion?: unknown; executables?: Record<string, unknown> })
      : null;
  if (
    value?.schemaVersion !== 1 ||
    value.executables === undefined ||
    typeof value.executables !== "object" ||
    Array.isArray(value.executables) ||
    Object.keys(value).sort().join() !== "executables,schemaVersion" ||
    value.executables === null ||
    !Object.entries(value.executables).every(
      ([provider, path]) =>
        ["codex", "claude"].includes(provider) && typeof path === "string" && path.startsWith("/"),
    )
  )
    throw Object.assign(new Error("Provider CLI overrides are invalid."), {
      code: "provider_cli_configuration_invalid",
    });
  return value.executables as Partial<Record<BackgroundProvider, string>>;
}
