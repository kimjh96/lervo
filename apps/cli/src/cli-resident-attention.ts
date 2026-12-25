import type { CliResidentStaleAttentionItemV1 } from "@lervo/application-contract";

import type { CliResidentObservation, StaleCliResident } from "./cli-resident-inspection.js";
import {
  HOST_FOLLOW_LAUNCHD_LABEL,
  HOST_FOLLOW_SYSTEMD_UNIT,
} from "./host-follow-service-identity.js";

/** The command that restarts each resident on macOS; null where the application offers it. */
export const CLI_RESIDENT_RESTART_COMMAND: Record<StaleCliResident["resident"], string | null> = {
  application_serve: null,
  knowledge_worker: "lervo knowledge worker --watch",
  knowledge_host_worker: "launchctl kickstart -k gui/$UID/com.lervo.knowledge.host",
  host_follow: `launchctl kickstart -k gui/$UID/${HOST_FOLLOW_LAUNCHD_LABEL}`,
};

/**
 * How each resident restarts, as one sentence; something the owner runs started each one. The
 * ADE's session host notice for an outdated core ends with the same outcome as `application_serve`.
 */
const RESTART: Record<StaleCliResident["resident"], string> = {
  application_serve:
    "It runs under the Lervo app's session host, which keeps running after the app quits. Pick a moment when no agent is working, then press Restart in the Lervo window's session host notice, or end the lervo-session-host process and reopen the Lervo app; working agents' turns stop, and each conversation continues when you open it",
  knowledge_worker: `When you choose, stop it (Ctrl-C) and run ${CLI_RESIDENT_RESTART_COMMAND.knowledge_worker} again in its repository`,
  knowledge_host_worker: `When you choose, restart the knowledge host service (${CLI_RESIDENT_RESTART_COMMAND.knowledge_host_worker}, or systemctl --user restart lervo-knowledge-host.service), or run lervo knowledge worker --watch --host again if you started it yourself`,
  host_follow: `When you choose, restart the host follower service (${CLI_RESIDENT_RESTART_COMMAND.host_follow}, or systemctl --user restart ${HOST_FOLLOW_SYSTEMD_UNIT})`,
};

/** The command each resident runs, as the owner would recognize it. */
export const CLI_RESIDENT_LABEL: Record<StaleCliResident["resident"], string> = {
  application_serve: "lervo application serve",
  knowledge_worker: "lervo knowledge worker",
  knowledge_host_worker: "lervo knowledge worker --host",
  host_follow: "lervo host follow",
};

/** The resident's command, running version, and installed version, for attention and upgrade. */
export function describeStaleCliResident(resident: StaleCliResident): string {
  return `${CLI_RESIDENT_LABEL[resident.resident]} (pid ${resident.processId}) runs lervo ${resident.runningVersion}; lervo ${resident.installedVersion} is installed`;
}

/** How to restart it when the owner chooses; Lervo never stops a resident itself. */
export function staleCliResidentInstruction(resident: StaleCliResident): string {
  return `${describeStaleCliResident(resident)}. It keeps the code it loaded until it restarts. ${RESTART[resident.resident]}. Lervo never stops it.`;
}

/** One owner item per stale resident; an unavailable or unknown observation adds none. */
export function cliResidentAttentionItems(
  observation: CliResidentObservation | null | undefined,
): CliResidentStaleAttentionItemV1[] {
  if (observation?.status !== "observed") return [];
  return observation.stale.map((resident) => ({
    schemaVersion: 1,
    kind: "cli_resident_stale",
    itemId: `cli_resident_stale_${resident.processId}`,
    state: "action_required",
    resident: resident.resident,
    processId: resident.processId,
    runningVersion: resident.runningVersion,
    installedVersion: resident.installedVersion,
    since: resident.startedAt,
    ageSeconds: resident.ageSeconds,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction: staleCliResidentInstruction(resident),
  }));
}
