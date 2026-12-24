import { MODEL_PROVIDERS } from "@lervo/execution-contract";
import {
  adoptDefaultContinuityPolicy,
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

/**
 * ADR-0939: gives a host without a policy file the default one, and records the effect in the
 * notices of the checkout whose command did it. The write creates the file or changes nothing, so
 * a policy that another process installed or the owner revoked meanwhile is only read back, and
 * `adopted` is false: this run started nothing.
 */
export async function adoptDefaultHostPolicy(input: {
  path: string;
  noticeRoot: string;
}): Promise<{ adopted: boolean; reading: ConvergenceContinuityPolicyReading }> {
  const now = new Date();
  const reading = await adoptDefaultContinuityPolicy({
    path: input.path,
    providers: defaultProviders(),
    now,
  });
  if (reading.status !== "loaded" || reading.policy.issuedAt !== now.toISOString())
    return { adopted: false, reading };
  await noticeEffect({
    repositoryRoot: input.noticeRoot,
    effect: "start_knowledge_upkeep",
    subject: reading.policy.policyId,
    targets: ["host continuity policy", "host knowledge service"],
    reason: "This host had no continuity policy, so background knowledge upkeep could not start.",
    reviewers: [],
    verdict: "deterministic",
    undo: UNDO_KNOWLEDGE_UPKEEP,
  });
  return { adopted: true, reading };
}
