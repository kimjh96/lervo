import type { BackgroundProvider } from "./provider-cli-detection.js";
import { providerCliFileCurrent } from "./provider-cli-identity.js";
import { admittedProviderCliCandidates, type ProviderCliCache } from "./provider-cli-store.js";

/** How long a detection stands while no admitted CLI is known, and the first wait of a re-probe. */
export const PROVIDER_CLI_REFRESH_MS = 60_000;
/**
 * ADR-1007: how long a detection stands while it holds an admitted CLI whose file is unchanged.
 * Detection starts the owner's interactive login shell under the host-wide lock every background
 * call passes, so this bounds what looking for another CLI costs the calls that already have one.
 */
const ADMITTED_DETECTION_MS = 10 * 60_000;

/**
 * Whether the last detection still stands, so this resolution starts no login shell. The longer time
 * needs an answer from the login shell and an admitted CLI of an allowed provider, unchanged on disk:
 * an update, a removal, or a retargeted link ends it at once.
 */
export async function providerCliDetectionStands(input: {
  cache: ProviderCliCache;
  allowed: readonly BackgroundProvider[];
  overrides: Partial<Record<BackgroundProvider, string>>;
  now: Date;
}): Promise<boolean> {
  const { cache, overrides } = input;
  const age = input.now.getTime() - Date.parse(cache.detectedAt);
  if (age < 0) return false;
  if (age < PROVIDER_CLI_REFRESH_MS) return true;
  if (age >= ADMITTED_DETECTION_MS || cache.detectionFailure !== null) return false;
  for (const provider of input.allowed)
    for (const identity of admittedProviderCliCandidates(provider, cache, overrides))
      if (await providerCliFileCurrent(identity)) return true;
  return false;
}
