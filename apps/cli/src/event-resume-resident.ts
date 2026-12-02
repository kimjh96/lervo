// The core-link resident's ports for event resume (ADR-0696 part 2): the repository of a session
// whose turn ended, the check of a repository, the resumed record, and timers that never hold the
// process. The host's registered repositories are checked when the resident starts.
import { randomUUID } from "node:crypto";

import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  recordCommitmentGateEvent,
  recordPendingCommitmentGateEvents,
} from "./agent-commitment-events.js";
import type { EventResumePorts } from "./event-resume.js";
import { currentWaitKeys, defaultResumeCheck } from "./event-resume-check.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { noteCommitmentDeliveryFailures } from "./commitment-delivery-attention.js";
import { loadRoomContext } from "./room-context.js";

export function residentEventResume(
  environment: NodeJS.ProcessEnv = process.env,
): Omit<EventResumePorts, "deliver"> & { readonly launches: string } {
  return {
    launches: hostedLaunchRecordsPath(environment),
    repositories: async () =>
      (await listRegisteredRepositories(defaultRepositoryRegistryPath(environment))).map(
        (registration) => registration.repositoryRoot,
      ),
    repositoryOf: async (sessionId) => (await loadRoomContext(sessionId))?.repositoryRoot ?? null,
    check: defaultResumeCheck(environment),
    record: (root, payload) =>
      recordCommitmentGateEvent(root, { type: "agent.commitment.resumed", payload }),
    recordPending: (root) => recordPendingCommitmentGateEvents(root),
    waiting: currentWaitKeys,
    noteDeliveryFailed: (root, itemIds, now) =>
      noteCommitmentDeliveryFailures(root, "event_resume", itemIds, now),
    // The resident's standard error is its log; its standard output carries the core link.
    report: (root, message) => {
      process.stderr.write(`lervo event resume (${root}): ${message}\n`);
    },
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    newId: () => randomUUID(),
    now: () => new Date(),
  };
}
