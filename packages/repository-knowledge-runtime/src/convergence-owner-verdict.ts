import type { KnowledgeConvergenceOwnerFailureCode } from "@lervo/sync-contract";

/**
 * ADR-0466 ownership lifetime. A standalone owner's verdict is valid this long, and another host's
 * knowledge commit within it makes this host `contended`.
 */
export const CONVERGENCE_OWNER_LEASE_TTL_MS = 30 * 60_000;
/** After a manual release this host does not reclaim before a peer had one full lease to claim. */
export const CONVERGENCE_OWNER_YIELD_MS = CONVERGENCE_OWNER_LEASE_TTL_MS;

/**
 * - `owner`: this host may converge and commit knowledge outputs until `validUntil`.
 * - `waiting_owner`: another host holds a live lease; this host stays read-only.
 * - `unverifiable`: ownership cannot be proven: the host configuration is invalid, or an
 *   operator-written one still names the retired Hub (ADR-0694); this host stays read-only with
 *   attention. Fences written before ADR-0694 may also carry a Hub failure cause.
 * - `contended`: a standalone host saw another host's fresh knowledge commit; read-only with
 *   attention, because two unconfigured hosts are converging one repository.
 * - `ineligible`: written only before ADR-0694, when a host did not contend for the Hub lease.
 * - `yielding`: an operator released this host's lease; it does not reclaim until `yieldUntil`.
 */
export type ConvergenceOwnerRole =
  "owner" | "waiting_owner" | "unverifiable" | "contended" | "ineligible" | "yielding";

export type ConvergenceOwnerReason =
  | "lease_granted"
  | "lease_renewed"
  | "lease_held"
  | "hub_unavailable_within_lease"
  | "standalone_owner"
  | "convergence_owner_elsewhere"
  | "convergence_owner_unverifiable"
  | "convergence_owner_host_invalid"
  | "convergence_owner_transport_missing"
  | "convergence_owner_contended"
  | "knowledge_authority_unavailable"
  | "provider_not_admitted"
  | "convergence_owner_released"
  /** ADR-0694: an operator-written host configuration still names the retired Hub. */
  | "convergence_owner_hub_retired";

export interface ConvergenceOwnerHolder {
  hostHash: string;
  label: string | null;
  generation: number | null;
  /** Hub-clock expiry of the holder's lease, when known. */
  expiresAt: string | null;
}

export interface ConvergenceOwnerVerdict {
  role: ConvergenceOwnerRole;
  reason: ConvergenceOwnerReason;
  mode: "hub" | "standalone";
  hostHash: string | null;
  hostLabel: string | null;
  holder: ConvergenceOwnerHolder | null;
  /** Local instant until which this host may act as owner; null unless `owner`. */
  validUntil: string | null;
  /**
   * Local instant at which a non-owner should look again: when a lease expiry is known, or when an
   * `ineligible` host's provider observation lapses.
   */
  wakeAt: string | null;
  /** Local instant of the last Hub grant or renewal; null since ADR-0694 retired the Hub. */
  grantedAt: string | null;
  yieldUntil: string | null;
  observedAt: string;
  /**
   * Why the last Hub lease request proved nothing. Only fences written before ADR-0694 carry it;
   * absent reads as no recorded cause.
   */
  failureCode?: KnowledgeConvergenceOwnerFailureCode | null;
  /** The Hub's HTTP status for `failureCode`, when it answered with one. */
  httpStatus?: number | null;
}

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

/**
 * ADR-0694: an operator-written configuration that still names the retired Hub. Lervo never
 * rewrites it, so this host stays read-only until the operator changes or removes the file.
 */
export function hubRetiredVerdict(input: {
  now: number;
  host: { hostHash: string; hostLabel: string };
}): ConvergenceOwnerVerdict {
  return {
    role: "unverifiable",
    reason: "convergence_owner_hub_retired",
    mode: "hub",
    hostHash: input.host.hostHash,
    hostLabel: input.host.hostLabel,
    holder: null,
    validUntil: null,
    wakeAt: null,
    grantedAt: null,
    yieldUntil: null,
    observedAt: iso(input.now),
  };
}

/**
 * A standalone host owns unless another host's knowledge commit is newer than one lease lifetime.
 * Two unconfigured hosts therefore surface contention instead of silently double-owning.
 */
export function standaloneVerdict(input: {
  foreignCommits: readonly { hostHash: string; committedAt: number }[];
  now: number;
  host: { hostHash: string; hostLabel: string };
}): ConvergenceOwnerVerdict {
  const fresh = input.foreignCommits
    .filter((commit) => input.now - commit.committedAt < CONVERGENCE_OWNER_LEASE_TTL_MS)
    .sort((left, right) => right.committedAt - left.committedAt)[0];
  const base = {
    mode: "standalone" as const,
    hostHash: input.host.hostHash,
    hostLabel: input.host.hostLabel,
    grantedAt: null,
    yieldUntil: null,
    observedAt: iso(input.now),
  };
  if (fresh !== undefined)
    return {
      ...base,
      role: "contended",
      reason: "convergence_owner_contended",
      holder: { hostHash: fresh.hostHash, label: null, generation: null, expiresAt: null },
      validUntil: null,
      wakeAt: iso(fresh.committedAt + CONVERGENCE_OWNER_LEASE_TTL_MS),
    };
  return {
    ...base,
    role: "owner",
    reason: "standalone_owner",
    holder: {
      hostHash: input.host.hostHash,
      label: input.host.hostLabel,
      generation: null,
      expiresAt: null,
    },
    validUntil: iso(input.now + CONVERGENCE_OWNER_LEASE_TTL_MS),
    wakeAt: null,
  };
}

/** The holder identity whose change is recorded as `knowledge.convergence.owner.changed`. */
export function ownerHolderKey(verdict: ConvergenceOwnerVerdict | null): string | null {
  if (verdict === null || verdict.holder === null) return null;
  if (verdict.role !== "owner" && verdict.role !== "waiting_owner" && verdict.role !== "contended")
    return null;
  return `${verdict.holder.hostHash}#${verdict.holder.generation ?? "standalone"}`;
}
