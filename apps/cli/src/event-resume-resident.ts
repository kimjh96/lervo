// The core-link resident's ports for event resume (ADR-0696 part 2): the repository of a session
// whose turn ended, the check of a repository, the resumed record, and timers that never hold the
// process. A failed poll stops; the `Stop` gate names each wait it left unchecked at turn end.
import { randomUUID } from "node:crypto";

import {
  recordCommitmentGateEvent,
  recordPendingCommitmentGateEvents,
} from "./agent-commitment-events.js";
import type { EventResumePorts } from "./event-resume.js";
import { defaultResumeCheck } from "./event-resume-check.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { loadRoomContext } from "./room-context.js";

export function residentEventResume(
  environment: NodeJS.ProcessEnv = process.env,
): Omit<EventResumePorts, "deliver"> & { readonly launches: string } {
  return {
    launches: hostedLaunchRecordsPath(environment),
    repositoryOf: async (sessionId) => (await loadRoomContext(sessionId))?.repositoryRoot ?? null,
    check: defaultResumeCheck(environment),
    record: (root, payload) =>
      recordCommitmentGateEvent(root, { type: "agent.commitment.resumed", payload }),
    recordPending: (root) => recordPendingCommitmentGateEvents(root),
    // The resident's standard error is its log; its standard output carries the core link.
    report: (root, message) => {
      process.stderr.write(`lervo event resume (${root}): ${message}\n`);
    },
    // The anchor check's attention item is not recorded yet; the gate names the unchecked waits.
    forgeUnavailable: async () => undefined,
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    newId: () => randomUUID(),
    now: () => new Date(),
  };
}
