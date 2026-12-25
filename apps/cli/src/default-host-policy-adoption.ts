import { realpath } from "node:fs/promises";

import { MODEL_PROVIDERS } from "@lervo/execution-contract";
import {
  adoptDefaultContinuityPolicy,
  readUntoldContinuityStart,
  settleContinuityStarts,
  type ConvergenceContinuityPolicyReading,
} from "@lervo/repository-knowledge-runtime";

import { noticeEffect } from "./effect-notice.js";
import { defaultHostedProvider } from "./hosted-session-adapters.js";

/** Plans the revocation of the host policy; the host resident then stops for every project. */
export const STOP_KNOWLEDGE_UPKEEP = "lervo knowledge convergence delegation renewal-policy revoke";

/** The one way back from an adopted default policy, as its notice and receipt print it. */
export const UNDO_KNOWLEDGE_UPKEEP = `${STOP_KNOWLEDGE_UPKEEP}, then again with --apply <policy-id>`;

/** The background providers a default policy allows, the one a conversation starts with first. */
const defaultProviders = () => [
  ...MODEL_PROVIDERS.filter((provider) => provider === defaultHostedProvider),
  ...MODEL_PROVIDERS.filter((provider) => provider !== defaultHostedProvider),
];

/** The adopted policy in force whose start nobody was told about, or null. */
async function untoldStart(path: string, reading: ConvergenceContinuityPolicyReading) {
  if (reading.status !== "loaded" || reading.policy.state !== "active") return null;
  const { policyId } = reading.policy;
  const start = await readUntoldContinuityStart(path, policyId);
  return start === null ? null : { policyId, startedIn: start.startedIn };
}

/** Whether a run was cut after it started upkeep here and before it said so. */
export async function hostUpkeepStartUntold(
  path: string,
  reading: ConvergenceContinuityPolicyReading,
): Promise<boolean> {
  return (await untoldStart(path, reading)) !== null;
}

/**
 * ADR-0939: records the start of upkeep in the notices of the checkout whose command started it,
 * or of `commandRoot` when that checkout cannot keep it, and settles it. Returns whether there was
 * a start to tell; the caller then prints it. The record is settled last and the notice is keyed by
 * the policy, so a run cut in between adds no second notice. A start that no checkout could keep
 * stays untold, so the next command prints it again and tries again.
 */
export async function tellHostUpkeepStart(input: {
  path: string;
  reading: ConvergenceContinuityPolicyReading;
  commandRoot: string;
}): Promise<boolean> {
  const start = await untoldStart(input.path, input.reading);
  if (start === null) {
    if (input.reading.status === "loaded") await settleContinuityStarts(input.path);
    return false;
  }
  // Resolved first, because recording a notice would create a folder that is gone.
  const startedIn =
    start.startedIn === null ? null : await realpath(start.startedIn).catch(() => null);
  const kept =
    (startedIn !== null && (await noticeStart(startedIn, start.policyId))) ||
    (await noticeStart(input.commandRoot, start.policyId));
  if (kept) await settleContinuityStarts(input.path);
  return true;
}

/** Keeps the notice of one start in a checkout; false when that checkout cannot hold it. */
function noticeStart(repositoryRoot: string, policyId: string): Promise<boolean> {
  return noticeEffect({
    repositoryRoot,
    effect: "start_knowledge_upkeep",
    subject: policyId,
    targets: ["host continuity policy", "host knowledge service"],
    reason: "This host had no continuity policy, so background knowledge upkeep could not start.",
    reviewers: [],
    verdict: "deterministic",
    undo: UNDO_KNOWLEDGE_UPKEEP,
  });
}

/**
 * ADR-0939: gives a host without a policy file the default one, and tells it. The write creates
 * the file or changes nothing, so a policy that another process installed or the owner revoked
 * meanwhile is only read back, and `adopted` is false: this run started nothing.
 */
export async function adoptDefaultHostPolicy(input: {
  path: string;
  commandRoot: string;
}): Promise<{ adopted: boolean; reading: ConvergenceContinuityPolicyReading }> {
  const reading = await adoptDefaultContinuityPolicy({
    path: input.path,
    providers: defaultProviders(),
    startedIn: input.commandRoot,
    now: new Date(),
  });
  return { adopted: await tellHostUpkeepStart({ ...input, reading }), reading };
}
