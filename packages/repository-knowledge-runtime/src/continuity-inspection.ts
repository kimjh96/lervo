import { readKnowledgeProviderPauseStates } from "./provider-admission-inspection.js";
import { readProviderCliProjection, providerCliFindings } from "./provider-cli-findings.js";
import {
  continuityFindings,
  localContinuityFindings,
  type ContinuityDelegationObservation,
  type ContinuityFinding,
} from "./continuity-findings.js";
import {
  readConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicyReading,
} from "./continuity-policy-store.js";
import {
  readConvergenceContinuityState,
  type ConvergenceContinuityState,
} from "./continuity-state.js";
import { readConvergenceOwnerFence } from "./convergence-owner-fence.js";
import { standalonePeerHosts } from "./convergence-owner-history.js";
import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import { loadConvergenceDelegation } from "./delegation.js";
import { decideDelegationRenewal } from "./delegation-continuity-decision.js";
import {
  inspectKnowledgeResidentHealth,
  residentHealthFailure,
  type KnowledgeResidentHealth,
} from "./resident-health.js";
import { observeResidentHost, type ResidentHostObservation } from "./resident-host-observation.js";
import { readResidentCycleState, type ResidentCycleFailure } from "./resident-cycle-state.js";

export interface ConvergenceContinuityInspection {
  delegation: ContinuityDelegationObservation;
  policy: ConvergenceContinuityPolicyReading;
  state: ConvergenceContinuityState | null;
  verdict: ConvergenceOwnerVerdict | null;
  resident: KnowledgeResidentHealth | null;
  lastFailure: ResidentCycleFailure | null;
  findings: ContinuityFinding[];
}

/**
 * Read-only ADR-0469 inspection of one checkout without contacting the Hub. Delegation, policy,
 * and lease facts are read live; owner-host, Hub, and peer facts come from the last
 * resident reconciliation. Callers add what only they can observe, such as hook freshness.
 */
export async function inspectConvergenceContinuity(input: {
  repositoryRoot: string;
  policyPath: string | null;
  now?: Date;
  hookRuntime?: "current" | "unavailable" | "unknown";
  replicaDiverged?: boolean;
  /** ADR-0470: which host runs the resident; observed from the fleet and host status if absent. */
  residentHost?: ResidentHostObservation | null;
}): Promise<ConvergenceContinuityInspection> {
  const now = (input.now ?? new Date()).getTime();
  const root = input.repositoryRoot;
  let delegation: ContinuityDelegationObservation;
  let renewal: ReturnType<typeof decideDelegationRenewal> | null = null;
  const policy: ConvergenceContinuityPolicyReading =
    input.policyPath === null
      ? { status: "absent" }
      : await readConvergenceContinuityPolicy(input.policyPath);
  try {
    const loaded = (await loadConvergenceDelegation(root))?.delegation ?? null;
    if (loaded === null) delegation = { state: "missing" };
    else {
      delegation =
        loaded.state === "revoked"
          ? { state: "revoked", expiresAt: loaded.expiresAt }
          : Date.parse(loaded.expiresAt) <= now
            ? { state: "expired", expiresAt: loaded.expiresAt }
            : { state: "active", expiresAt: loaded.expiresAt };
      renewal = decideDelegationRenewal({ delegation: loaded, policy, now });
    }
  } catch {
    delegation = { state: "invalid" };
  }
  const [state, fence, health, residentHost, residentCycle] = await Promise.all([
    readConvergenceContinuityState(root),
    readConvergenceOwnerFence(root),
    readResidentHealth(root, new Date(now)),
    input.residentHost !== undefined
      ? Promise.resolve(input.residentHost)
      : observeResidentHost(root, new Date(now)).catch(() => null),
    readResidentCycleState(root),
  ]);
  const { resident } = health;
  const policyActive = policy.status === "loaded" && policy.policy.state === "active";
  // ADR-0939: a revoked policy stops the host's residents, so an absent one is no gap.
  const policyRevoked = policy.status === "loaded" && policy.policy.state === "revoked";
  const expected = !policyRevoked && (delegation.state !== "missing" || policyActive);
  const findings = [
    ...providerCliFindings(
      await readProviderCliProjection(root),
      await readKnowledgeProviderPauseStates({ now: new Date(now) }),
      new Date(now),
    ),
    ...continuityFindings({
      now,
      delegation,
      policy,
      renewal,
      continuationFailure: state?.continuationFailure?.code ?? null,
      ownerHost: state?.ownerHost ?? null,
      verdict:
        fence === null
          ? null
          : {
              role: fence.verdict.role,
              reason: fence.verdict.reason,
              failureCode: fence.verdict.failureCode ?? null,
            },
    }),
    // ADR-0694: the resident found old Hub settings; their paths stay in its own process.
    ...(state?.findings.filter((finding) => finding.code === "hub_settings_unused") ?? []),
    ...(await standalonePeerFindings(root, state?.ownerHost.state ?? null, fence?.verdict, now)),
    ...localContinuityFindings({
      now,
      expected,
      stateObservedAt: state?.observedAt ?? null,
      stateDueAt: state?.nextReconcileAt ?? null,
      residentRunning: resident === null ? null : resident.status !== "not_running",
      residentHealthFailure: health.failure,
      hookRuntime: input.hookRuntime ?? "unknown",
      replicaDiverged: input.replicaDiverged ?? false,
      residentHold: resident?.status === "degraded" ? resident.reason : null,
      residentHost,
      owner: fence?.verdict.role === "owner",
      residentCycle,
    }),
  ];
  return {
    delegation,
    policy,
    state,
    verdict: fence?.verdict ?? null,
    resident,
    lastFailure: residentCycle?.lastFailure ?? null,
    findings,
  };
}

/** The resident's health, or the code its record failed to read with. */
async function readResidentHealth(
  root: string,
  now: Date,
): Promise<
  { resident: KnowledgeResidentHealth; failure: null } | { resident: null; failure: string }
> {
  try {
    return { resident: await inspectKnowledgeResidentHealth(root, now), failure: null };
  } catch (error) {
    return { resident: null, failure: residentHealthFailure(error) };
  }
}

/**
 * ADR-0656: a standalone host yields only for one lease lifetime after it sees another host's
 * fresh knowledge commit, so two hosts that both maintain a project keep doing so. One finding
 * makes that visible whenever another host's knowledge commits reached this branch or its
 * upstream's last fetch within a week, whether that host is standalone or coordinates through
 * the Hub.
 */
async function standalonePeerFindings(
  root: string,
  ownerHostState: string | null,
  verdict: ConvergenceOwnerVerdict | undefined,
  now: number,
): Promise<ContinuityFinding[]> {
  const hostHash = verdict?.hostHash ?? null;
  if (ownerHostState !== "standalone" || hostHash === null) return [];
  const peers = await standalonePeerHosts({
    repositoryRoot: root,
    hostHash,
    now,
  }).catch(() => []);
  return peers.length === 0
    ? []
    : [{ code: "standalone_peer_active", severity: "attention", detail: null }];
}
