import { MODEL_PROVIDERS } from "@lervo/execution-contract";
import { openProjectStorage } from "@lervo/project-storage";
import { defaultRepositoryRegistryPath, registerRepository } from "@lervo/repository-registry";
import {
  adoptDefaultContinuityPolicy,
  defaultConvergenceContinuityPolicyPath,
  knowledgeResidentHoldReason,
  loadConvergenceDelegation,
  readConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicyReading,
} from "@lervo/repository-knowledge-runtime";

import { errorCode } from "./command-error-output.js";
import { noticeEffect } from "./effect-notice.js";
import { activateLocalEventWriter } from "./event-writer-activation-stage.js";
import { defaultHostedProvider } from "./hosted-session-adapters.js";
import { createKnowledgeConvergenceContinuity } from "./knowledge-convergence-ownership.js";
import {
  onboardHostResidentService,
  type HostServiceOnboarding,
} from "./knowledge-host-service-onboarding.js";

export interface KnowledgeContinuityOnboarding {
  /** The host policy this run found or adopted; a revoked or invalid one starts nothing. */
  policy: "adopted" | "active" | "absent" | "revoked" | "invalid" | "unavailable";
  /** Whether the host registry now lists this checkout, so the doctor and residents cover it. */
  registered: boolean;
  delegation: string;
  ownerHost: string;
  /** Codes of what stopped or limits upkeep here, a failure of this run included. */
  findings: string[];
  /** ADR-0470: the writer activation onboarding ran first, or the blocker that held it. */
  eventWriter?: "current" | "activated" | { held: string };
  /** The host resident service that runs the upkeep; null when this run did not reach it. */
  hostService: HostServiceOnboarding | null;
}

/** Plans the revocation of the host policy; the host resident then stops for every project. */
export const STOP_KNOWLEDGE_UPKEEP = "lervo knowledge convergence delegation renewal-policy revoke";

type Reading = ConvergenceContinuityPolicyReading;

const policyState = (reading: Reading): "active" | "absent" | "revoked" | "invalid" =>
  reading.status === "loaded" ? reading.policy.state : reading.status;

/** The background providers a default policy allows, the one a conversation starts with first. */
const defaultProviders = () => [
  ...MODEL_PROVIDERS.filter((provider) => provider === defaultHostedProvider),
  ...MODEL_PROVIDERS.filter((provider) => provider !== defaultHostedProvider),
];

/**
 * ADR-0939: a host without a policy file adopts the default one for its first project. A checkout
 * that already has a delegation keeps ADR-0469's path, which adopts that delegation's own scope.
 */
async function hostPolicy(
  root: string,
  path: string,
  current: Reading,
): Promise<KnowledgeContinuityOnboarding["policy"]> {
  if (current.status !== "absent" || (await loadConvergenceDelegation(root)) !== null)
    return policyState(current);
  const adopted = await adoptDefaultContinuityPolicy({
    path,
    providers: defaultProviders(),
    now: new Date(),
  });
  if (policyState(adopted) !== "active" || adopted.status !== "loaded") return policyState(adopted);
  await noticeEffect({
    repositoryRoot: root,
    effect: "start_knowledge_upkeep",
    subject: adopted.policy.policyId,
    targets: ["host continuity policy", "host knowledge service"],
    reason: "This host had no continuity policy, so background knowledge upkeep could not start.",
    reviewers: [],
    verdict: "deterministic",
    undo: `${STOP_KNOWLEDGE_UPKEEP}, then again with --apply <policy-id>`,
  });
  return "adopted";
}

/** Derives the owner-host configuration and seeds or renews the delegation, once, now. */
async function reconcileCheckout(
  root: string,
): Promise<Pick<KnowledgeContinuityOnboarding, "delegation" | "ownerHost" | "findings"> | null> {
  const storage = await openProjectStorage(root);
  try {
    if (knowledgeResidentHoldReason(storage.writableEventSchemaVersion) !== null)
      return {
        delegation: "unobserved",
        ownerHost: "unobserved",
        findings: ["event_schema_outdated"],
      };
    const state = await createKnowledgeConvergenceContinuity(storage).reconcile({ force: true });
    if (state === null) return null;
    return {
      delegation: state.delegation.state,
      ownerHost: state.ownerHost.state,
      findings: state.findings
        .filter((finding) => finding.severity !== "info")
        .map((finding) => finding.code),
    };
  } finally {
    await storage.close();
  }
}

/**
 * ADR-0469 and ADR-0939 default onboarding: a newly initialized or registered checkout joins the
 * host registry, the host gets a continuity policy and the resident service when it has neither,
 * and one reconciliation seeds the delegation, so upkeep starts without a command. A policy the
 * owner revoked starts nothing. Failures never fail the calling command: each one is a finding,
 * and the resident or `lervo upgrade --apply` tries again.
 */
export async function onboardKnowledgeContinuity(input: {
  repositoryRoot: string;
  register: boolean;
  hostService?: () => Promise<HostServiceOnboarding>;
}): Promise<KnowledgeContinuityOnboarding> {
  const root = input.repositoryRoot;
  const result: KnowledgeContinuityOnboarding = {
    policy: "unavailable",
    registered: !input.register,
    delegation: "unobserved",
    ownerHost: "unobserved",
    findings: [],
    hostService: null,
  };
  try {
    const path = defaultConvergenceContinuityPolicyPath();
    if (path === null) {
      result.findings.push("continuity_policy_path_unavailable");
      return result;
    }
    const current = await readConvergenceContinuityPolicy(path);
    result.policy = policyState(current);
    if (result.policy === "revoked" || result.policy === "invalid") {
      result.findings.push(`continuity_policy_${result.policy}`);
      return result;
    }
    if (input.register) {
      await registerRepository({
        registryPath: defaultRepositoryRegistryPath(),
        repositoryRoot: root,
      });
      result.registered = true;
    }
    result.policy = await hostPolicy(root, path, current);
    // ADR-0470: a new or newly registered checkout whose only reader is this host's runtime
    // starts at the resident's event schema, with the same backup and plan as `lervo upgrade`.
    const activation = await activateLocalEventWriter(root);
    result.eventWriter =
      activation.status === "held" ? { held: activation.code } : activation.status;
    const reconciled = await reconcileCheckout(root);
    if (reconciled === null) result.findings.push("continuity_reconciliation_busy");
    else Object.assign(result, reconciled);
    result.hostService = await (input.hostService ?? onboardHostResidentService)();
  } catch (error) {
    result.findings.push(errorCode(error));
  }
  return result;
}
