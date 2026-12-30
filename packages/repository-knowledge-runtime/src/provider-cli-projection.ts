import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  isProviderCliAdmissionProjection,
  type ProviderCliAdmissionProjection,
  type ProviderCliObservation,
} from "@lervo/sync-contract";
import { PROVIDER_CLI_REFRESH_MS } from "./provider-cli-detection-schedule.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";
import { readWorkerProviderSelection } from "./provider-cli-selection.js";
export const PROVIDER_CLI_STATE_PATH = ".lervo/state/knowledge/provider-clis.json";
export async function readProviderCliProjection(
  root: string,
): Promise<ProviderCliAdmissionProjection | null> {
  const recorded = await recordedProjection(root);
  return recorded === null
    ? null
    : { ...recorded, selected: await readWorkerProviderSelection(root) };
}

async function recordedProjection(root: string): Promise<ProviderCliAdmissionProjection | null> {
  const file = await readPrivateJsonFile(resolve(root, PROVIDER_CLI_STATE_PATH), 64 * 1024);
  return file.status === "read" && isProviderCliAdmissionProjection(file.value) ? file.value : null;
}

/**
 * Records what an admission saw. When the record already says the same, only its time would change,
 * and that is written at most once in `PROVIDER_CLI_REFRESH_MS`: each write wakes this repository's
 * resident and the Mac's file watching.
 */
export async function recordProviderCliProjection(
  root: string,
  projection: ProviderCliAdmissionProjection,
): Promise<void> {
  const recorded = await recordedProjection(root);
  if (recorded !== null) {
    const age = Date.parse(projection.observedAt) - Date.parse(recorded.observedAt);
    const sameFacts = isDeepStrictEqual(
      { ...recorded, observedAt: null },
      { ...projection, observedAt: null },
    );
    if (sameFacts && age >= 0 && age < PROVIDER_CLI_REFRESH_MS) return;
  }
  await writePrivateJsonFile(resolve(root, PROVIDER_CLI_STATE_PATH), projection);
}

export async function providerCliProjection(
  root: string,
  observedAt: Date,
  detectionFailure: string | null,
  providers: ProviderCliObservation[],
  waiting: boolean,
): Promise<ProviderCliAdmissionProjection> {
  return {
    observedAt: observedAt.toISOString(),
    detectionFailure,
    providers,
    selected: await readWorkerProviderSelection(root),
    waiting,
  };
}
