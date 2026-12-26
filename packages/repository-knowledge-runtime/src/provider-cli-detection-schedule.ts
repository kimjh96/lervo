import type { ProviderCliCache } from "./provider-cli-store.js";

/** How long a detection stands whatever comes of it, and the first wait of a re-probe. */
export const PROVIDER_CLI_REFRESH_MS = 60_000;
/**
 * ADR-1008: how long a detection stands for a resolution that selects a CLI from it. Detection
 * starts the owner's interactive login shell under the host-wide lock every background call passes,
 * so this bounds what looking for another CLI costs the calls that already have one.
 */
const SELECTING_DETECTION_MS = 10 * 60_000;

/**
 * What the last detection is still good for at `now`: any resolution, only one that selects a CLI
 * from it, or none. A selection is the only proof that it still serves; an unchanged file is not,
 * since its interpreter may be gone or its provider paused. The longer time needs the PATH of the
 * owner's interactive shell: the fallback of ADR-0762 may name fewer CLIs.
 */
export function providerCliDetectionUse(
  cache: ProviderCliCache,
  now: Date,
): "any" | "selecting" | "none" {
  const age = now.getTime() - Date.parse(cache.detectedAt);
  if (age < 0) return "none";
  if (age < PROVIDER_CLI_REFRESH_MS) return "any";
  return age < SELECTING_DETECTION_MS && cache.interactiveLogin === true ? "selecting" : "none";
}
