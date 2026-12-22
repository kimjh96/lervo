import {
  providerCliSkipReasons,
  type ProviderCliAdmissionProjection,
  type ProviderCliSkipReason,
} from "@lervo/sync-contract";
import type { KnowledgeProviderAdmissionState } from "./provider-admission.js";
import type { ContinuityFinding } from "./continuity-findings.js";
export { readProviderCliProjection } from "./provider-cli-projection.js";

/**
 * Upkeep belongs to provider admission, including when a fallback keeps work moving. A candidate a
 * spent probe budget skipped needs attention on its own, since it stays unprobed until the budget
 * window closes; other skips are visible in the projection and in the waiting finding.
 *
 * At most 32 findings leave here. Pauses, a detection failure and the waiting finding come first and
 * are never cut, since the waiting detail names every candidate with its reason; per-candidate
 * findings fill the rest, attention before info, so a long candidate list drops only the plain
 * detected and admitted lines first (ADR-0864).
 */
export function providerCliFindings(
  state: ProviderCliAdmissionProjection | null,
  pauses: readonly (KnowledgeProviderAdmissionState & { provider: "codex" | "claude" })[] = [],
  now: Date = new Date(),
): ContinuityFinding[] {
  const findings: ContinuityFinding[] = [];
  const candidates: ContinuityFinding[] = [];
  const finding = (
    code: ContinuityFinding["code"],
    severity: ContinuityFinding["severity"],
    detail: string | null,
  ): ContinuityFinding => ({ code, severity, detail, actor: "provider admission" });
  for (const pause of pauses) {
    if (!pause.paused) continue;
    const age =
      pause.observedAt === null
        ? "unknown"
        : Math.max(0, now.getTime() - Date.parse(pause.observedAt));
    findings.push(
      finding(
        "provider_not_admitted",
        "attention",
        `${pause.provider}:paused:${pause.reason}:observed_at=${pause.observedAt}:age_ms=${age}:next_reprobe_at=${pause.nextReprobeAt}:reset_at=${pause.resetAt}`,
      ),
    );
  }
  if (state === null) return findings.slice(0, FINDING_BOUND);
  if (state.detectionFailure !== null)
    findings.push(finding("provider_detection_failed", "attention", state.detectionFailure));
  if (state.waiting)
    findings.push(
      finding(
        "provider_not_admitted",
        "attention",
        state.providers.length === 0
          ? "none_detected"
          : state.providers
              .map(
                (cli) =>
                  `${cli.provider}:${cli.version}:${cli.admitted ? "admitted" : (cli.reason ?? "unknown")}`,
              )
              .join(","),
      ),
    );
  for (const cli of state.providers) {
    const detail = `${cli.provider}:${cli.version}`;
    candidates.push(finding("provider_cli_detected", "info", detail));
    if (cli.reason === "probe_budget_spent")
      candidates.push(finding("provider_not_admitted", "attention", `${detail}:${cli.reason}`));
    if (!cli.admitted && (cli.reason === null || skipReason(cli.reason))) continue;
    candidates.push(
      cli.admitted
        ? finding("provider_cli_admitted", "info", detail)
        : finding("provider_cli_rejected", "attention", `${detail}:${cli.reason}`),
    );
  }
  const room = Math.max(0, FINDING_BOUND - findings.length);
  const kept =
    candidates.length <= room
      ? candidates
      : [
          ...candidates.filter((item) => item.severity !== "info"),
          ...candidates.filter((item) => item.severity === "info"),
        ].slice(0, room);
  return [...findings, ...kept].slice(0, FINDING_BOUND);
}

const FINDING_BOUND = 32;

const skipReason = (reason: string): reason is ProviderCliSkipReason =>
  providerCliSkipReasons.includes(reason as ProviderCliSkipReason);
