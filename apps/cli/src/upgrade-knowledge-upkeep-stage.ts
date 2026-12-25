// The upgrade stage that gives a host with projects and no continuity policy the default one.
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";
import {
  defaultConvergenceContinuityPolicyPath,
  loadConvergenceDelegation,
  readConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicyReading,
} from "@lervo/repository-knowledge-runtime";

import {
  adoptDefaultHostPolicy,
  hostUpkeepStartUntold,
  tellHostUpkeepStart,
} from "./default-host-policy-adoption.js";
import {
  readHostRepositoryRoots,
  type UnresolvedRepositoryRoot,
} from "./knowledge-host-repositories.js";

/** Why this host's background knowledge upkeep needs a policy from the upgrade, or does not. */
export type KnowledgeUpkeepReason =
  | "continuity_policy_missing"
  /** An earlier run started upkeep and was cut before it said so. */
  | "continuity_start_untold"
  | "continuity_policy_path_unavailable"
  | "continuity_policy_active"
  | "continuity_policy_revoked"
  | "continuity_policy_invalid"
  | "host_registry_unreadable"
  | "no_registered_project"
  /** No registered project's folder could be resolved. */
  | "registered_projects_unresolved"
  | "delegation_supplies_policy"
  | "no_project_to_start";

export interface KnowledgeUpkeepStage {
  /** `current` also covers what an upgrade must not change; the reason tells them apart. */
  disposition: "current" | "safe_apply";
  reason: KnowledgeUpkeepReason;
  /** Registered projects this judgment could not look into, each with why. */
  unresolvedRoots: UnresolvedRepositoryRoot[];
}

const nothingToApply = (
  reason: KnowledgeUpkeepReason,
  unresolvedRoots: UnresolvedRepositoryRoot[] = [],
): KnowledgeUpkeepStage => ({ disposition: "current", reason, unresolvedRoots });

function policyReason(policy: ConvergenceContinuityPolicyReading): KnowledgeUpkeepReason {
  if (policy.status === "absent") return "continuity_policy_missing";
  return policy.status === "invalid"
    ? "continuity_policy_invalid"
    : `continuity_policy_${policy.policy.state}`;
}

/** What a checkout's delegation means for a host without a policy. */
type DelegationStanding =
  /** ADR-0469 derives the host policy from it, with the scope someone chose. */
  | "supplies_policy"
  /** None, or one that ran out: the default policy seeds or renews it. */
  | "waits_for_policy"
  /** Revoked, or unreadable: a policy starts nothing here. */
  | "stays_off";

async function delegationStanding(root: string, now: Date): Promise<DelegationStanding> {
  const read = await loadConvergenceDelegation(root).catch(() => "unreadable" as const);
  if (read === null) return "waits_for_policy";
  if (read === "unreadable" || read.delegation.state !== "active") return "stays_off";
  return Date.parse(read.delegation.expiresAt) > now.getTime()
    ? "supplies_policy"
    : "waits_for_policy";
}

async function registryReadable(): Promise<boolean> {
  try {
    await listRegisteredRepositories(defaultRepositoryRegistryPath());
    return true;
  } catch {
    return false;
  }
}

/**
 * ADR-0939: a host that already had projects gets its policy from `lervo upgrade --apply`, not
 * only from the next project it adds. Any policy file, and a delegation ADR-0469 can derive one
 * from, keep their own path. A project whose folder does not resolve may hold such a delegation: it
 * does not hold the default back, and the stage names it.
 */
export async function inspectKnowledgeUpkeepStage(now = new Date()): Promise<KnowledgeUpkeepStage> {
  const path = defaultConvergenceContinuityPolicyPath();
  if (path === null) return nothingToApply("continuity_policy_path_unavailable");
  const policy = await readConvergenceContinuityPolicy(path);
  const reason = policyReason(policy);
  if (await hostUpkeepStartUntold(path, policy))
    return { disposition: "safe_apply", reason: "continuity_start_untold", unresolvedRoots: [] };
  if (reason !== "continuity_policy_missing") return nothingToApply(reason);
  const { roots, unresolved } = await readHostRepositoryRoots();
  if (roots.length === 0) {
    if (unresolved.length > 0) return nothingToApply("registered_projects_unresolved", unresolved);
    return nothingToApply(
      (await registryReadable()) ? "no_registered_project" : "host_registry_unreadable",
    );
  }
  const standings = await Promise.all(roots.map((root) => delegationStanding(root, now)));
  if (standings.includes("supplies_policy"))
    return nothingToApply("delegation_supplies_policy", unresolved);
  return standings.includes("waits_for_policy")
    ? { disposition: "safe_apply", reason, unresolvedRoots: unresolved }
    : nothingToApply("no_project_to_start", unresolved);
}

/**
 * Looks again, then adopts the policy, or tells the start an earlier run did not. When it does
 * neither, the reason is what it found instead.
 */
export async function applyKnowledgeUpkeepStage(
  commandRoot: string,
): Promise<{ applied: boolean; reason: KnowledgeUpkeepReason }> {
  const stage = await inspectKnowledgeUpkeepStage();
  const path = defaultConvergenceContinuityPolicyPath();
  if (stage.disposition !== "safe_apply" || path === null)
    return { applied: false, reason: stage.reason };
  if (stage.reason === "continuity_start_untold") {
    const reading = await readConvergenceContinuityPolicy(path);
    const told = await tellHostUpkeepStart({ path, reading, commandRoot });
    return { applied: told, reason: told ? stage.reason : policyReason(reading) };
  }
  const { adopted, reading } = await adoptDefaultHostPolicy({ path, commandRoot });
  return { applied: adopted, reason: adopted ? stage.reason : policyReason(reading) };
}
