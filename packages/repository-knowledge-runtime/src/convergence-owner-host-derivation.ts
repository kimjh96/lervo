import { randomBytes } from "node:crypto";
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceOwnerFailure } from "@lervo/sync-contract";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  parseConvergenceOwnerHostConfig,
  readConvergenceOwnerHost,
  type ConvergenceOwnerHostConfig,
  type ConvergenceOwnerHubCoordinates,
} from "./convergence-owner-host.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/**
 * ADR-0469 zero-touch owner-host configuration. A checkout whose host configuration was created
 * automatically (or never created) follows the Hub coordinates this host already uses for sync;
 * an operator-written configuration is never changed. The marker records which configuration
 * Lervo wrote, so a later hand edit is recognized as operator-owned.
 */
export const CONVERGENCE_OWNER_HOST_DERIVATION_PATH =
  ".lervo/state/knowledge/convergence-owner-host-derivation.json";

export type ConvergenceOwnerHubSource = "node_runtime" | "host_repository";

export interface ConvergenceOwnerHubCandidate {
  source: ConvergenceOwnerHubSource;
  hub: ConvergenceOwnerHubCoordinates;
  /**
   * ADR-0656: omitted for this project's own credential (or its Node's); `absent` for a Hub that
   * another repository uses, paired with the path where this project's own token belongs.
   */
  credential?: "absent";
}

interface DerivationMarker {
  schemaVersion: 1;
  configHash: string;
  source: ConvergenceOwnerHubSource | "none";
  derivedAt: string;
  /** ADR-0470: the written Hub coordinates failed their probe; re-probe them every round. */
  unproven?: true;
}

export type ConvergenceOwnerHostOrigin = "absent" | "legacy_default" | "automatic" | "operator";

export type ConvergenceOwnerHostDerivation =
  | { status: "operator" }
  | { status: "invalid" }
  | { status: "unchanged"; mode: "hub" | "standalone"; source: ConvergenceOwnerHubSource | "none" }
  | { status: "derived"; mode: "hub" | "standalone"; source: ConvergenceOwnerHubSource | "none" };

export interface ConvergenceOwnerHostDerivationResult {
  derivation: ConvergenceOwnerHostDerivation;
  /** The last Hub probe that kept this host standalone; null when no probe failed. */
  hubFailure: KnowledgeConvergenceOwnerFailure | null;
  /** The written coordinates name this project's own token, which does not exist yet. */
  credentialAbsent?: true;
}

/**
 * ADR-0596: the operator's `publication.checks` is left out, so adding an ignore list to a derived
 * configuration keeps it automatic; derivation carries the list over instead of dropping it.
 */
export function convergenceOwnerHostConfigHash(config: ConvergenceOwnerHostConfig): string {
  if (config.publication?.checks === undefined) return sha256(canonicalJson(config));
  const { checks: _checks, ...publication } = config.publication;
  return sha256(canonicalJson({ ...config, publication }));
}

/** Pure: whether Lervo may rewrite this host configuration. */
export function convergenceOwnerHostOrigin(
  config: ConvergenceOwnerHostConfig | null,
  marker: { configHash: string } | null,
): ConvergenceOwnerHostOrigin {
  if (config === null) return "absent";
  if (marker !== null && marker.configHash === convergenceOwnerHostConfigHash(config))
    return "automatic";
  if (
    marker === null &&
    config.coordination.mode === "standalone" &&
    config.hostLabel === "local" &&
    config.publication === undefined
  )
    return "legacy_default";
  return "operator";
}

/** Pure: the operator-facing label for this host, never a hostname when a role name fits. */
export function convergenceHostLabel(input: {
  platform: NodeJS.Platform;
  release: string;
  hostname: string;
}): string {
  if (input.platform === "darwin") return "mac";
  if (input.platform === "linux" && /microsoft/iu.test(input.release)) return "wsl";
  const label = input.hostname
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  return /^[a-z0-9][a-z0-9-]{0,31}$/u.test(label) ? label : "host";
}

async function readMarker(root: string): Promise<DerivationMarker | null> {
  const file = await readPrivateJsonFile(
    resolve(root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH),
    4_096,
  );
  if (file.status !== "read") return null;
  const value = file.value as Partial<DerivationMarker> | null;
  return value?.schemaVersion === 1 &&
    typeof value.configHash === "string" &&
    typeof value.derivedAt === "string" &&
    ["node_runtime", "host_repository", "none"].includes(String(value.source))
    ? (value as DerivationMarker)
    : null;
}

/**
 * Derives and writes this checkout's owner-host configuration when Lervo owns it. Hub mode is
 * chosen only after a probe proves the candidate coordinates are usable for this project, so a
 * working standalone host never degrades into `unverifiable`. ADR-0708: knowledge publication is
 * retired, so a derived configuration carries no `publication` setting; one written earlier is
 * dropped the next time Lervo writes the configuration.
 */
export async function deriveConvergenceOwnerHost(input: {
  root: string;
  candidates: readonly ConvergenceOwnerHubCandidate[];
  probe: (hub: ConvergenceOwnerHubCoordinates) => Promise<KnowledgeConvergenceOwnerFailure | null>;
  hostLabel: string;
  now: Date;
  random?: () => string;
  /**
   * ADR-0656: the project, read at this reconciliation. Its ID recognizes a token path of another
   * project pinned by an earlier release.
   */
  project?: { projectId: string };
}): Promise<ConvergenceOwnerHostDerivationResult> {
  let current: ConvergenceOwnerHostConfig | null;
  try {
    current = (await readConvergenceOwnerHost(input.root))?.config ?? null;
  } catch {
    return { derivation: { status: "invalid" }, hubFailure: null };
  }
  const marker = await readMarker(input.root);
  if (convergenceOwnerHostOrigin(current, marker) === "operator")
    return { derivation: { status: "operator" }, hubFailure: null };

  let chosen: ConvergenceOwnerHubCandidate | null = null;
  let hubFailure: KnowledgeConvergenceOwnerFailure | null = null;
  // ADR-0694: only the project's own credentials coordinate it through a Hub. A Hub that other
  // checkouts use, offered without a credential of its own (ADR-0656), no longer holds this host
  // read-only, so removing this host's own Hub sources retires the Hub for every checkout.
  const candidates = input.candidates.filter((candidate) => candidate.credential === undefined);
  const pinned = current?.coordination.mode === "hub" ? current.coordination.hub : null;
  // ADR-0656: another project's token path an earlier release pinned becomes this project's own.
  const currentHub = pinned === null ? null : ownTokenCoordinates(pinned, input.project?.projectId);
  const borrowed = currentHub !== pinned;
  for (const candidate of candidates) {
    // Unchanged coordinates were proven when they were written; the lease reports later failures.
    if (
      currentHub !== null &&
      !borrowed &&
      marker?.unproven !== true &&
      canonicalJson(currentHub) === canonicalJson(candidate.hub)
    ) {
      chosen = candidate;
      break;
    }
    const failure = await input.probe(candidate.hub);
    if (failure === null) {
      chosen = candidate;
      break;
    }
    hubFailure ??= failure;
  }
  const unproven = chosen === null ? (candidates[0] ?? null) : null;
  // A proven Hub configuration whose candidates all fail their probe stays as written (ADR-0471).
  // ADR-0694: once no source names a Hub this host may use, the Hub is retired here and the host
  // becomes standalone, keeping its identity.
  if (
    chosen === null &&
    currentHub !== null &&
    !borrowed &&
    candidates.length > 0 &&
    marker?.unproven !== true
  )
    return {
      derivation: { status: "unchanged", mode: "hub", source: marker?.source ?? "none" },
      hubFailure,
      ...((await ownTokenAbsent(currentHub, input.project?.projectId))
        ? { credentialAbsent: true as const }
        : {}),
    };

  // ADR-0470: Hub coordinates that exist but are refused or unreachable never fall back to
  // standalone, whose verdict owns unconditionally: another host may hold the Hub lease. The
  // most specific own candidate is written unproven, so the lease reports `unverifiable` and this
  // host stays read-only until coordination works. Standalone is only for hosts without any.
  const desired = parseConvergenceOwnerHostConfig({
    schemaVersion: 1,
    hostId: current?.hostId ?? `hst_${(input.random ?? (() => randomBytes(16).toString("hex")))()}`,
    hostLabel: input.hostLabel,
    coordination:
      (chosen ?? unproven) === null
        ? { mode: "standalone" }
        : { mode: "hub", hub: (chosen ?? unproven)!.hub },
  });
  const source = (chosen ?? unproven)?.source ?? "none";
  const unchanged =
    current !== null &&
    convergenceOwnerHostConfigHash(current) === convergenceOwnerHostConfigHash(desired);
  if (!unchanged)
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_PATH), desired);
  const isUnproven = chosen === null && unproven !== null;
  if (!unchanged || marker === null || (marker.unproven === true) !== isUnproven)
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH), {
      schemaVersion: 1,
      configHash: convergenceOwnerHostConfigHash(desired),
      source,
      derivedAt: unchanged && marker !== null ? marker.derivedAt : input.now.toISOString(),
      ...(isUnproven ? { unproven: true as const } : {}),
    } satisfies DerivationMarker);
  return {
    derivation: {
      status: unchanged ? "unchanged" : "derived",
      mode: desired.coordination.mode,
      source,
    },
    hubFailure: chosen === null ? hubFailure : null,
    ...(unproven !== null && (await ownTokenAbsent(unproven.hub, input.project?.projectId))
      ? { credentialAbsent: true as const }
      : {}),
  };
}

/** A token path under another project's `nodes/<projectId>/`, moved to this project's own. */
function ownTokenCoordinates(
  hub: ConvergenceOwnerHubCoordinates,
  projectId: string | undefined,
): ConvergenceOwnerHubCoordinates {
  const match = /^(.*[\\/]nodes[\\/])(prj_[A-Za-z0-9_-]+)([\\/].*)$/u.exec(hub.bearerTokenFile);
  return projectId === undefined || match === null || match[2] === projectId
    ? hub
    : { ...hub, bearerTokenFile: `${match[1]}${projectId}${match[3]}` };
}

/**
 * True when the coordinates name this project's own token, `nodes/<projectId>/secrets/
 * hub-sync.token`, and that file does not exist: the project has no credential of its own yet.
 */
async function ownTokenAbsent(
  hub: ConvergenceOwnerHubCoordinates,
  projectId: string | undefined,
): Promise<boolean> {
  const own = /[\\/]nodes[\\/](prj_[A-Za-z0-9_-]+)[\\/]secrets[\\/]hub-sync\.token$/u.exec(
    hub.bearerTokenFile,
  );
  if (projectId === undefined || own?.[1] !== projectId) return false;
  return lstat(hub.bearerTokenFile).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
}
