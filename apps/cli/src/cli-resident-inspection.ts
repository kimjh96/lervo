// ADR-0685: which live residents run another CLI version than the one installed on this host.
// The inspection reads records and observes processes; it never stops or signals anything.
import { createProcessObserver, type ProcessObservation } from "@lervo/node-work-admission";
import { resolve } from "node:path";

import { CLI_BIN_RELATIVE_PATH, readCurrentCliInstall } from "./cli-install-pointer.js";
import {
  cliResidentsDirectory,
  readCliResidentRecords,
  type CliResidentKind,
} from "./cli-resident-record.js";
import { activeCliEntry, installedCliVersion } from "./installed-cli-version.js";

/** A live resident that loaded another CLI version than the installed one. */
export interface StaleCliResident {
  resident: CliResidentKind;
  processId: number;
  runningVersion: string;
  installedVersion: string;
  startedAt: string;
  ageSeconds: number;
}

/**
 * `installedVersion` is null when no installed CLI could be read; then no resident is judged and
 * every live record counts as unknown. `unknownCount` is the records whose resident could not be
 * judged: unreadable, or a process whose birth cannot be observed now. Unknown is never current.
 */
export interface CliResidentInspection {
  status: "observed";
  installedVersion: string | null;
  stale: StaleCliResident[];
  unknownCount: number;
}

export interface CliResidentInspectionPorts {
  directory?: string;
  installedVersion?: () => Promise<string | null>;
  observeProcess?: (pid: number) => ProcessObservation;
  now?: Date;
}

/**
 * The version new `lervo` commands run: the install the `lervo` link names (ADR-0571), or the
 * `current` pointer (ADR-0488) on a host whose link is elsewhere.
 */
export async function hostInstalledCliVersion(): Promise<string | null> {
  const entry = await activeCliEntry();
  const linked = entry === null ? null : await installedCliVersion(entry);
  if (linked !== null) return linked;
  const current = await readCurrentCliInstall();
  return current === null ? null : installedCliVersion(resolve(current, CLI_BIN_RELATIVE_PATH));
}

export async function inspectCliResidents(
  ports: CliResidentInspectionPorts = {},
): Promise<CliResidentInspection> {
  const [installedVersion, readings] = await Promise.all([
    (ports.installedVersion ?? hostInstalledCliVersion)().catch(() => null),
    readCliResidentRecords(ports.directory ?? cliResidentsDirectory()),
  ]);
  const observe = ports.observeProcess ?? createProcessObserver();
  const now = (ports.now ?? new Date()).getTime();
  const stale: StaleCliResident[] = [];
  let unknownCount = 0;
  for (const reading of readings) {
    if (reading.status === "unreadable") {
      if (observe(reading.processId).status !== "absent") unknownCount += 1;
      continue;
    }
    const { record } = reading;
    const observed = observe(record.processId);
    if (observed.status === "absent") continue;
    if (observed.status === "unknown" || installedVersion === null) {
      unknownCount += 1;
      continue;
    }
    // Another birth under the same pid: the recorded resident is gone.
    if (observed.identity !== record.processIdentity) continue;
    if (record.cliVersion === installedVersion) continue;
    stale.push({
      resident: record.resident,
      processId: record.processId,
      runningVersion: record.cliVersion,
      installedVersion,
      startedAt: record.startedAt,
      ageSeconds: Math.max(0, Math.floor((now - Date.parse(record.startedAt)) / 1000)),
    });
  }
  stale.sort((left, right) => left.processId - right.processId);
  return { status: "observed", installedVersion, stale, unknownCount };
}

/** An inspection that failed, such as on an unsafe directory; it never reads as "none stale". */
export type CliResidentObservation = CliResidentInspection | { status: "unavailable" };

export async function observeCliResidents(
  ports?: CliResidentInspectionPorts,
): Promise<CliResidentObservation> {
  return inspectCliResidents(ports).catch(() => ({ status: "unavailable" as const }));
}
