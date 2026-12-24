import { resolve } from "node:path";

import type { DocumentRouteResolutionContext } from "@lervo/repository-knowledge";

import { assertConvergenceDelegation, loadConvergenceDelegation } from "./delegation.js";
import { knowledgeProviderAdmissionState } from "./provider-admission.js";
import { providerCliAdmittedHere, providerCliCacheDirectory } from "./provider-cli-store.js";

/**
 * Whether the background can classify here. A missing or unvalidated background authority never
 * promises it, and neither does a delegation alone: since ADR-0939 a host gets one before any
 * provider is installed, so the promise needs a provider this host has admitted (ADR-0540).
 */
export async function inspectDocumentRouteResolutionContext(input: {
  repositoryRoot: string;
  admissionDirectory?: string;
}): Promise<DocumentRouteResolutionContext> {
  const unavailable: DocumentRouteResolutionContext = { providerAvailable: false };
  const providerClis =
    input.admissionDirectory === undefined
      ? providerCliCacheDirectory()
      : resolve(input.admissionDirectory, "provider-clis");
  try {
    const loaded = await loadConvergenceDelegation(input.repositoryRoot);
    if (loaded === null) return unavailable;
    for (const provider of loaded.delegation.providers) {
      const delegation = await assertConvergenceDelegation({
        repositoryRoot: input.repositoryRoot,
        projectId: loaded.delegation.projectId,
        expectedHash: loaded.contentHash,
        provider,
      });
      if (delegation.resourceCeilings.maximumProviderCalls < 1) continue;
      const admission = await knowledgeProviderAdmissionState({
        provider,
        ...(input.admissionDirectory === undefined ? {} : { directory: input.admissionDirectory }),
      });
      if (!admission.paused && (await providerCliAdmittedHere(provider, providerClis)))
        return { providerAvailable: true };
    }
    return unavailable;
  } catch {
    return unavailable;
  }
}
