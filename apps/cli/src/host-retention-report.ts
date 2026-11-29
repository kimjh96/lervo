/**
 * ADR-0665: what one retention run did, kept apart from what the run it follows did. `ran` with an
 * empty `removed` list means nothing was due; `skipped` means retention could not run and kept
 * everything it had not removed yet, for the reason given.
 */
export type HostRetentionSkipReason =
  | "lock_busy"
  | "journal_invalid"
  | "references_unavailable"
  | "removal_failed"
  | "retention_failed";

export type HostInstallRetention =
  | {
      status: "ran";
      removed: string[];
      /** Install directories left after the run, against `bound`. */
      remaining: number;
      bound: number;
      /** Installs kept only because a live process or a service may still run them. */
      keptForConsumers: number;
    }
  | { status: "skipped"; reason: HostRetentionSkipReason; removed: string[] };

export type HostRuntimeRetention =
  | { status: "ran"; removed: number }
  | { status: "skipped"; reason: "lock_busy" | "references_unavailable" | "retention_failed" };

export interface HostRetentionReport {
  installs: HostInstallRetention;
  runtimes: HostRuntimeRetention;
}

/** A follower pass's report, with the passes in a row that left either side above its bound. */
export interface HostFollowRetention extends HostRetentionReport {
  overBoundPasses: number;
}

/** Passes in a row above the bound after which `--follow --status` names an attention item. */
export const HOST_RETENTION_ATTENTION_PASSES = 3;

/** The reason a CommandFailure or other error stopped a retention run. */
export function retentionSkipReason(error: unknown): HostRetentionSkipReason {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "host_upgrade_in_progress") return "lock_busy";
  if (code === "host_upgrade_journal_invalid") return "journal_invalid";
  if (code === "host_upgrade_link_not_managed") return "references_unavailable";
  return "retention_failed";
}

/** Whether installs or runtimes stayed above their bound, including because retention skipped. */
export function retentionOverBound(report: HostRetentionReport): boolean {
  return (
    report.installs.status === "skipped" ||
    report.installs.remaining > report.installs.bound ||
    report.runtimes.status === "skipped"
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function validInstalls(value: unknown): boolean {
  if (!isRecord(value) || !strings(value.removed)) return false;
  if (value.status === "skipped") return typeof value.reason === "string";
  return (
    value.status === "ran" &&
    count(value.remaining) &&
    count(value.bound) &&
    count(value.keptForConsumers)
  );
}

function validRuntimes(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.status === "skipped") return typeof value.reason === "string";
  return value.status === "ran" && count(value.removed);
}

export function validFollowRetention(value: unknown): value is HostFollowRetention {
  return (
    isRecord(value) &&
    validInstalls(value.installs) &&
    validRuntimes(value.runtimes) &&
    count(value.overBoundPasses)
  );
}

function installsLine(installs: HostInstallRetention): string {
  if (installs.status === "skipped")
    return `installs: retention skipped (${installs.reason})${
      installs.removed.length === 0 ? "" : `, after removing ${installs.removed.length}`
    }`;
  const consumers =
    installs.keptForConsumers === 0
      ? ""
      : `, ${installs.keptForConsumers} kept for a live process or service`;
  return `installs: removed ${installs.removed.length}, ${installs.remaining} left (bound ${installs.bound})${consumers}`;
}

function runtimesLine(runtimes: HostRuntimeRetention): string {
  return runtimes.status === "skipped"
    ? `Node runtimes: retention skipped (${runtimes.reason})`
    : `Node runtimes: removed ${runtimes.removed}`;
}

export function retentionLines(report: HostRetentionReport): string[] {
  return [
    `retention ${installsLine(report.installs)}`,
    `retention ${runtimesLine(report.runtimes)}`,
  ];
}

/** The attention item for a follower whose retention stayed above its bound, or null. */
export function retentionAttention(retention: HostFollowRetention | undefined): string | null {
  if (retention === undefined || retention.overBoundPasses < HOST_RETENTION_ATTENTION_PASSES)
    return null;
  return `host_retention_over_bound: installs or Node runtimes stayed above their bound for ${retention.overBoundPasses} passes`;
}
