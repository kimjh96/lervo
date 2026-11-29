import { basename } from "node:path";

import type { InstallConsumer } from "./host-install-consumers.js";

/**
 * ADR-0665: what one retention run did, kept apart from what the run it follows did. `ran` with an
 * empty `removed` list means nothing was due; `skipped` means retention could not run and kept
 * everything it had not removed yet, for the reason given, with a short `detail` when one exists.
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
      /** Installs kept on purpose because a live process or a service may still run them. */
      keptForConsumers: InstallConsumer[];
      /** Installs left that no recorded reason keeps, such as a removal that did not happen. */
      unexplained: number;
    }
  | { status: "skipped"; reason: HostRetentionSkipReason; removed: string[]; detail?: string };

export type HostRuntimeRetention =
  | { status: "ran"; removed: number }
  | {
      status: "skipped";
      reason: "lock_busy" | "references_unavailable" | "retention_failed";
      detail?: string;
    };

export interface HostRetentionReport {
  installs: HostInstallRetention;
  runtimes: HostRuntimeRetention;
}

/**
 * A follower pass's report, with the passes in a row that left retention above its bound.
 * `countReset` names why that count started again from this pass, such as unreadable state.
 */
export interface HostFollowRetention extends HostRetentionReport {
  overBoundPasses: number;
  countReset?: "follow_state_invalid";
}

/** Passes in a row above the bound after which `--follow --status` names an attention item. */
export const HOST_RETENTION_ATTENTION_PASSES = 3;

/** A short, path-free description of an error: its code, else the start of its message. */
export function retentionDetail(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code !== "") return code;
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 120);
}

/** The reason a CommandFailure or other error stopped a retention run. */
export function retentionSkipReason(error: unknown): HostRetentionSkipReason {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "host_upgrade_in_progress") return "lock_busy";
  if (code === "host_upgrade_journal_invalid") return "journal_invalid";
  if (code === "host_upgrade_link_not_managed") return "references_unavailable";
  return "retention_failed";
}

/** A skipped install run for `error`, with its reason and detail. */
export function skippedInstalls(
  error: unknown,
  removed: string[] = [],
  reason: HostRetentionSkipReason = retentionSkipReason(error),
): HostInstallRetention {
  return {
    status: "skipped",
    reason,
    removed,
    detail: retentionDetail(error),
  };
}

/**
 * Whether retention left anything above its bound without a recorded reason: a side it could
 * not run, or installs nothing keeps. Installs kept on purpose for consumers never count.
 */
export function retentionOverBound(report: HostRetentionReport): boolean {
  return (
    report.installs.status === "skipped" ||
    report.installs.unexplained > 0 ||
    report.runtimes.status === "skipped"
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
const optionalString = (value: unknown) => value === undefined || typeof value === "string";

function validConsumer(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.installDirectory === "string" &&
    (value.pid === null || count(value.pid)) &&
    typeof value.process === "string" &&
    ["named", "unproven", "service"].includes(value.evidence as string)
  );
}

function validInstalls(value: unknown): boolean {
  if (!isRecord(value) || !strings(value.removed)) return false;
  if (value.status === "skipped")
    return typeof value.reason === "string" && optionalString(value.detail);
  return (
    value.status === "ran" &&
    count(value.remaining) &&
    count(value.bound) &&
    count(value.unexplained) &&
    Array.isArray(value.keptForConsumers) &&
    value.keptForConsumers.every(validConsumer)
  );
}

function validRuntimes(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.status === "skipped")
    return typeof value.reason === "string" && optionalString(value.detail);
  return value.status === "ran" && count(value.removed);
}

export function validFollowRetention(value: unknown): value is HostFollowRetention {
  return (
    isRecord(value) &&
    validInstalls(value.installs) &&
    validRuntimes(value.runtimes) &&
    count(value.overBoundPasses) &&
    (value.countReset === undefined || value.countReset === "follow_state_invalid")
  );
}

const skippedLine = (subject: string, reason: string, detail: string | undefined) =>
  `${subject}: retention skipped (${reason}${detail === undefined ? "" : `: ${detail}`})`;

/** One line per consumer that keeps installs, with what to do to release them. */
function consumerLines(consumers: readonly InstallConsumer[]): string[] {
  const groups = new Map<string, { consumer: InstallConsumer; installs: string[] }>();
  for (const consumer of consumers) {
    const key = `${consumer.pid ?? "service"}:${consumer.process}:${consumer.evidence}`;
    const group = groups.get(key) ?? { consumer, installs: [] };
    group.installs.push(basename(consumer.installDirectory));
    groups.set(key, group);
  }
  return [...groups.values()].map(({ consumer, installs }) => {
    const kept = installs.sort().join(", ");
    if (consumer.pid === null)
      return `  kept ${kept} for a Lervo service definition that names it; reinstall or remove that service to release it`;
    const why =
      consumer.evidence === "unproven"
        ? " (it runs through a Lervo link and shows no install, so every install stays)"
        : "";
    return `  kept ${kept} for pid ${consumer.pid} (${consumer.process})${why}; restart that process, such as ADE or the Node service, to release it`;
  });
}

function installsLines(installs: HostInstallRetention): string[] {
  if (installs.status === "skipped")
    return [
      `${skippedLine("installs", installs.reason, installs.detail)}${
        installs.removed.length === 0 ? "" : `, after removing ${installs.removed.length}`
      }`,
    ];
  const unexplained = installs.unexplained === 0 ? "" : `, ${installs.unexplained} unexplained`;
  return [
    `installs: removed ${installs.removed.length}, ${installs.remaining} left (bound ${installs.bound})${unexplained}`,
    ...consumerLines(installs.keptForConsumers),
  ];
}

function runtimesLine(runtimes: HostRuntimeRetention): string {
  return runtimes.status === "skipped"
    ? skippedLine("Node runtimes", runtimes.reason, runtimes.detail)
    : `Node runtimes: removed ${runtimes.removed}`;
}

export function retentionLines(report: HostRetentionReport): string[] {
  const [installs = "", ...consumers] = installsLines(report.installs);
  return [`retention ${installs}`, ...consumers, `retention ${runtimesLine(report.runtimes)}`];
}

/** The attention item for a follower whose retention stayed above its bound, or null. */
export function retentionAttention(retention: HostFollowRetention | undefined): string | null {
  if (retention === undefined || retention.overBoundPasses < HOST_RETENTION_ATTENTION_PASSES)
    return null;
  return `host_retention_over_bound: retention could not run or left installs no recorded reason keeps for ${retention.overBoundPasses} passes`;
}
