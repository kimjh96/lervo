import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import {
  CONVERGENCE_OWNER_HOST_PATH,
  parseConvergenceOwnerHostConfig,
  readConvergenceOwnerHost,
  type ConvergenceOwnerHostConfig,
} from "./convergence-owner-host.js";
import {
  migrateDerivedKnowledgePublicationSettings,
  withOperatorPublicationChecks,
  type KnowledgePublicationSettings,
} from "./knowledge-publication-settings.js";
import { readPrivateJsonFile, writePrivateJsonFile } from "./private-state-file.js";

/**
 * ADR-0469 zero-touch owner-host configuration. A checkout whose host configuration was created
 * automatically (or never created) is derived by Lervo; an operator-written configuration is
 * never changed. The marker records which configuration Lervo wrote, so a later hand edit is
 * recognized as operator-owned. ADR-0694 retired the Hub: every configuration Lervo derives is
 * `standalone`, and one it wrote in Hub mode before keeps its `hostId` and publication setting.
 */
export const CONVERGENCE_OWNER_HOST_DERIVATION_PATH =
  ".lervo/state/knowledge/convergence-owner-host-derivation.json";

const PUBLICATION_PROBE_INTERVAL_MS = 6 * 60 * 60_000;

interface DerivationMarker {
  schemaVersion: 1;
  configHash: string;
  /** Markers written before ADR-0694 may name the Hub source that derived the configuration. */
  source: "node_runtime" | "host_repository" | "none";
  derivedAt: string;
  publicationProbedAt: string | null;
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
  publication: "configured" | "unavailable" | "not_applicable";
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
    (value.publicationProbedAt === null || typeof value.publicationProbedAt === "string") &&
    ["node_runtime", "host_repository", "none"].includes(String(value.source))
    ? (value as DerivationMarker)
    : null;
}

/**
 * Derives and writes this checkout's owner-host configuration when Lervo owns it. ADR-0694: the
 * configuration is always `standalone`. A configuration Lervo wrote in Hub mode turns
 * `standalone` here, keeping its `hostId` and publication setting. An operator-written one is
 * never changed, whatever its mode; a Hub mode there leaves this host read-only, which the owner
 * check reports. Publication is enabled only when the host's own `gh` session can serve it, and
 * a derived setting is probed again every six hours (ADR-0473).
 */
export async function deriveConvergenceOwnerHost(input: {
  root: string;
  publication: () => Promise<KnowledgePublicationSettings | null>;
  hostLabel: string;
  now: Date;
  random?: () => string;
}): Promise<ConvergenceOwnerHostDerivationResult> {
  let current: ConvergenceOwnerHostConfig | null;
  try {
    current = (await readConvergenceOwnerHost(input.root))?.config ?? null;
  } catch {
    return { derivation: { status: "invalid" }, publication: "not_applicable" };
  }
  const marker = await readMarker(input.root);
  if (convergenceOwnerHostOrigin(current, marker) === "operator")
    return { derivation: { status: "operator" }, publication: "not_applicable" };

  // ADR-0473: a derived publication setting is probed again on the same interval, so a remote
  // whose default branch changed, or a base derived from a stale local ref, is corrected. A failed
  // probe keeps the current setting, and fixed default roots become the delegation scope. A probe
  // that throws failed too; it must not leave a Hub-mode file Lervo wrote in place (ADR-0694).
  const probeDue =
    marker?.publicationProbedAt === null ||
    marker?.publicationProbedAt === undefined ||
    input.now.getTime() - Date.parse(marker.publicationProbedAt) >= PUBLICATION_PROBE_INTERVAL_MS;
  const probed = probeDue ? await input.publication().catch(() => null) : null;
  const kept =
    current?.publication === undefined
      ? undefined
      : migrateDerivedKnowledgePublicationSettings(current.publication);
  const derived = probed ?? kept;
  const publication =
    derived === undefined
      ? undefined
      : withOperatorPublicationChecks(derived, current?.publication);
  const desired = parseConvergenceOwnerHostConfig({
    schemaVersion: 1,
    hostId: current?.hostId ?? `hst_${(input.random ?? (() => randomBytes(16).toString("hex")))()}`,
    hostLabel: input.hostLabel,
    coordination: { mode: "standalone" },
    ...(publication === undefined ? {} : { publication }),
  });
  const unchanged =
    current !== null &&
    convergenceOwnerHostConfigHash(current) === convergenceOwnerHostConfigHash(desired);
  if (!unchanged)
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_PATH), desired);
  if (
    !unchanged ||
    probeDue ||
    marker === null ||
    marker.unproven === true ||
    marker.source !== "none"
  )
    await writePrivateJsonFile(resolve(input.root, CONVERGENCE_OWNER_HOST_DERIVATION_PATH), {
      schemaVersion: 1,
      configHash: convergenceOwnerHostConfigHash(desired),
      source: "none",
      derivedAt: unchanged && marker !== null ? marker.derivedAt : input.now.toISOString(),
      publicationProbedAt: probeDue
        ? input.now.toISOString()
        : (marker?.publicationProbedAt ?? null),
    } satisfies DerivationMarker);
  return {
    derivation: { status: unchanged ? "unchanged" : "derived", mode: "standalone" },
    publication: desired.publication === undefined ? "unavailable" : "configured",
  };
}
