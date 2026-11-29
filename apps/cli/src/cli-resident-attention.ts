import type { CliResidentStaleAttentionItemV1 } from "@lervo/application-contract";

import type { CliResidentObservation, StaleCliResident } from "./cli-resident-inspection.js";

/** How each resident restarts; something the owner runs started each one. */
const RESTART: Record<StaleCliResident["resident"], string> = {
  application_serve:
    "pick a moment when no agent is working and restart the Lervo app together with its session host; that ends the agent sessions it hosts",
  knowledge_worker:
    "stop it (Ctrl-C) and run lervo knowledge worker --watch again in its repository",
  knowledge_host_worker:
    "restart the knowledge host service (launchctl kickstart -k gui/$UID/com.lervo.knowledge.host, or systemctl --user restart lervo-knowledge-host.service), or run lervo knowledge worker --watch --host again if you started it yourself",
  host_follow:
    "restart the host follower service (launchctl kickstart -k gui/$UID/com.lervo.host.follow, or systemctl --user restart lervo-host-follow.service)",
};

const LABEL: Record<StaleCliResident["resident"], string> = {
  application_serve: "lervo application serve",
  knowledge_worker: "lervo knowledge worker",
  knowledge_host_worker: "lervo knowledge worker --host",
  host_follow: "lervo host follow",
};

/** The resident's command, running version, and installed version, for attention and upgrade. */
export function describeStaleCliResident(resident: StaleCliResident): string {
  return `${LABEL[resident.resident]} (pid ${resident.processId}) runs lervo ${resident.runningVersion}; lervo ${resident.installedVersion} is installed`;
}

/** How to restart it when the owner chooses; Lervo never stops a resident itself. */
export function staleCliResidentInstruction(resident: StaleCliResident): string {
  return `${describeStaleCliResident(resident)}. It keeps the older code until it restarts. When you choose, ${RESTART[resident.resident]}. Lervo never stops it.`;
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
