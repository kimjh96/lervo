// The captured-commitment wake over the core link's room (ADR-0696): it delivers as event resume
// does, to the holder's session that works now or worked last, and a holder runs a turn when any
// of its sessions does, as the room saw them.
import { readPrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { CapturedWake, type CapturedWakePorts } from "./captured-wake.js";
import { roomResumeDelivery } from "./event-resume.js";
import { HOSTED_LAUNCH_FILE_BYTES, isHostedLaunchRecord } from "./hosted-launch-records.js";
import type { RoomLink } from "./room-link.js";

/** Every session of `agentId` the hosted launch records keep, in any conversation. */
async function sessionsOfAgent(launches: string, agentId: string): Promise<string[]> {
  const file = await readPrivateJsonFile(launches, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status !== "read") return [];
  const records = (file.value as { records?: unknown }).records;
  const sessions = (Array.isArray(records) ? records : [])
    .filter(isHostedLaunchRecord)
    .filter((record) => record.agentId === agentId)
    .map((record) => record.sessionId);
  return [...new Set(sessions)];
}

/**
 * The wake over `rooms`, or none when the resident was given no ports for it. It delivers as event
 * resume does, and a holder runs a turn when any of its sessions does, as the room saw them.
 */
export function capturedWakeOver(
  rooms: Pick<RoomLink, "working" | "fromLervo" | "router">,
  ports: Omit<CapturedWakePorts, "deliver" | "running"> | undefined,
  launches: string,
): CapturedWake | undefined {
  if (ports === undefined) return undefined;
  const wake = new CapturedWake({
    ...ports,
    deliver: roomResumeDelivery(rooms, launches),
    running: async (agentId) =>
      rooms.router.activity.running(await sessionsOfAgent(launches, agentId)) !== null,
  });
  void wake.start();
  return wake;
}
