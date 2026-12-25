import {
  DEFAULT_CONTINUITY_HORIZON_DAYS,
  DEFAULT_CONTINUITY_RENEWAL,
  sealConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicy,
  type ConvergenceDelegationTemplate,
} from "./continuity-policy.js";
import {
  adoptConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicyReading,
} from "./continuity-policy-store.js";
import {
  continuityPolicyDraftPath,
  recordContinuityStart,
  withdrawContinuityStart,
} from "./continuity-policy-start.js";

const DAY_MS = 24 * 60 * 60_000;

/** The decision a policy cites when Lervo starts upkeep on a host that never had one. */
export const DEFAULT_CONTINUITY_REFERENCE = "ADR-0939";

/** What one upkeep run may cost on a host whose owner set no limits (ADR-0939). */
export const DEFAULT_CONTINUITY_CEILINGS = {
  maximumStages: 8,
  maximumDocuments: 3,
  maximumSourceBytes: 1_048_576,
  maximumProviderCalls: 8,
} as const;

const DEFAULT_WORKER_ROLE = "developer";
const DEFAULT_KNOWLEDGE_ROOTS = ["docs", "README.md", "AGENTS.md", "CLAUDE.md"] as const;
const DEFAULT_INTEGRATION_REF = "refs/heads/lervo/knowledge-integration";

type Providers = ConvergenceDelegationTemplate["providers"];

function defaultContinuityPolicy(providers: Providers, now: Date): ConvergenceContinuityPolicy {
  return sealConvergenceContinuityPolicy({
    schemaVersion: 1,
    state: "active",
    authority: { kind: "owner_instruction", reference: DEFAULT_CONTINUITY_REFERENCE },
    issuedAt: now.toISOString(),
    horizonAt: new Date(now.getTime() + DEFAULT_CONTINUITY_HORIZON_DAYS * DAY_MS).toISOString(),
    renewal: { ...DEFAULT_CONTINUITY_RENEWAL },
    seeding: { fromPeer: true, fromTemplate: true },
    limits: { providers: [...providers], resourceCeilings: { ...DEFAULT_CONTINUITY_CEILINGS } },
    template: {
      parentRoleId: DEFAULT_WORKER_ROLE,
      roleIds: {
        generator: DEFAULT_WORKER_ROLE,
        reviewer: DEFAULT_WORKER_ROLE,
        writer: DEFAULT_WORKER_ROLE,
        integrator: DEFAULT_WORKER_ROLE,
      },
      canonicalRoots: [...DEFAULT_KNOWLEDGE_ROOTS],
      normalizationRoots: [...DEFAULT_KNOWLEDGE_ROOTS],
      providers: [...providers],
      integrationRef: DEFAULT_INTEGRATION_REF,
      resourceCeilings: { ...DEFAULT_CONTINUITY_CEILINGS },
      verificationSuite: "repository_default",
    },
  });
}

/**
 * ADR-0939: gives a host without any policy file the default one, so its first project gets
 * background upkeep. A revoked, invalid, or installed policy stays as it is and is returned.
 * `providers` lists who may do the work, the preferred one first. An adopted policy leaves an
 * untold start naming `startedIn`, which the caller tells and settles.
 */
export async function adoptDefaultContinuityPolicy(input: {
  path: string;
  providers: Providers;
  startedIn: string;
  now: Date;
}): Promise<ConvergenceContinuityPolicyReading> {
  const policy = defaultContinuityPolicy(input.providers, input.now);
  await recordContinuityStart(input.path, policy.policyId, input.startedIn);
  const reading = await adoptConvergenceContinuityPolicy(
    input.path,
    policy,
    continuityPolicyDraftPath(input.path, policy.policyId),
  );
  if (reading.status !== "loaded" || reading.policy.policyId !== policy.policyId)
    await withdrawContinuityStart(input.path, policy.policyId);
  return reading;
}
