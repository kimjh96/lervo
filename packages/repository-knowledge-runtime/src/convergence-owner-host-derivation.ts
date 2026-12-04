import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  parseConvergenceOwnerHostConfig,
  readConvergenceOwnerHost,
  type ConvergenceOwnerHostConfig,
} from "./convergence-owner-host.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/**
 * ADR-0469 zero-touch owner-host configuration. A checkout whose host configuration was created
 * automatically (or never created) is derived by Lervo; an operator-written configuration is
 * never changed. The marker records which configuration Lervo wrote, so a later hand edit is
 * recognized as operator-owned. ADR-0694 retired the Hub: every configuration Lervo derives is
 * `standalone`, and one it wrote in Hub mode before keeps its `hostId`.
 */
export const CONVERGENCE_OWNER_HOST_DERIVATION_PATH =
  ".lervo/state/knowledge/convergence-owner-host-derivation.json";

interface DerivationMarker {
  schemaVersion: 1;
  configHash: string;
  /** Markers written before ADR-0694 may name the Hub source that derived the configuration. */
  source: "node_runtime" | "host_repository" | "none";
  derivedAt: string;
  /** Markers written before ADR-0694 may carry `unproven`; it is read and never written. */
  unproven?: true;
}

export type ConvergenceOwnerHostOrigin = "absent" | "legacy_default" | "automatic" | "operator";

export type ConvergenceOwnerHostDerivation =
  | { status: "operator" }
  | { status: "invalid" }
  | { status: "unchanged" | "derived"; mode: "standalone" };

export interface ConvergenceOwnerHostDerivationResult {
  derivation: ConvergenceOwnerHostDerivation;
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
 * Derives and writes this checkout's owner-host configuration when Lervo owns it. ADR-0694: the
 * configuration is always `standalone`. A configuration Lervo wrote in Hub mode turns
 * `standalone` here, keeping its `hostId`. An operator-written one is never changed, whatever its
 * mode; a Hub mode there leaves this host read-only, which the owner check reports. ADR-0708:
 * knowledge publication is retired, so a derived configuration carries no `publication` setting,
 * and one written earlier is dropped the next time Lervo writes the configuration.
 */
export async function deriveConvergenceOwnerHost(input: {
  root: string;
  hostLabel: string;
  now: Date;
  random?: () => string;
}): Promise<ConvergenceOwnerHostDerivationResult> {
  let current: ConvergenceOwnerHostConfig | null;
  try {
    current = (await readConvergenceOwnerHost(input.root))?.config ?? null;
  } catch {
    return { derivation: { status: "invalid" } };
  }
  const marker = await readMarker(input.root);
  if (convergenceOwnerHostOrigin(current, marker) === "operator")
    return { derivation: { status: "operator" } };

  const desired = parseConvergenceOwnerHostConfig({
    schemaVersion: 1,
    hostId: current?.hostId ?? `hst_${(input.random ?? (() => randomBytes(16).toString("hex")))()}`,
    hostLabel: input.hostLabel,
    coordination: { mode: "standalone" },
  });
  const unchanged =
    current !== null &&
    convergenceOwnerHostConfigHash(current) === convergenceOwnerHostConfigHash(desired);
  if (!unchanged)
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_PATH), desired);
  if (!unchanged || marker === null || marker.unproven === true || marker.source !== "none")
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH), {
      schemaVersion: 1,
      configHash: convergenceOwnerHostConfigHash(desired),
      source: "none",
      derivedAt: unchanged && marker !== null ? marker.derivedAt : input.now.toISOString(),
    } satisfies DerivationMarker);
  return {
    derivation: { status: unchanged ? "unchanged" : "derived", mode: "standalone" },
  };
}
