import type { registry } from "./agent-registry.js";
import { clearOwedAgentEvent, oweAgentEvent, settleOwedAgentEvent } from "./owed-agent-event.js";
import type {
  WorkforceAgent,
  WorkforceEvent,
  WorkforceEventRecorder,
  WorkforceEventRecording,
} from "./types.js";
import { transition } from "./workforce-state-io.js";

/**
 * Writes the registry read as `current` with `agents` in place of its own, and records `event`. The
 * event is owed on disk before the registry changes, so when the process ends in between, the next
 * change records it.
 */
export async function changeAgentRegistry<T>(input: {
  current: Pick<Awaited<ReturnType<typeof registry>>, "path" | "lockPath" | "source" | "value">;
  agents: WorkforceAgent[];
  now: Date;
  result: T;
  /** Absent for upkeep that is local operational state and records no event. */
  event?: WorkforceEvent;
  recordEvent?: WorkforceEventRecorder | undefined;
  eventRecording?: WorkforceEventRecording | undefined;
}): Promise<T> {
  const { current, event, recordEvent } = input;
  const { path, lockPath, source } = current;
  const content = `${JSON.stringify({ ...current.value, agents: input.agents }, null, 2)}\n`;
  const base = { path, lockPath, now: input.now, content, result: input.result };
  const sharedRecorder = input.eventRecording === "caller_receipt" ? undefined : recordEvent;
  const settle = () => settleOwedAgentEvent(path, source, sharedRecorder);
  if (event === undefined || sharedRecorder === undefined)
    return transition({
      ...base,
      expectedBefore: source,
      beforeWrite: settle,
      ...(event === undefined ? {} : { event }),
      ...(recordEvent === undefined ? {} : { recordEvent }),
    });
  let owed = event;
  return transition({
    ...base,
    expectedBefore: source,
    beforeWrite: async () => {
      await settle();
      owed = await oweAgentEvent(path, { before: source, after: content, event });
    },
    event,
    recordEvent: async () => {
      await sharedRecorder(owed);
      try {
        await clearOwedAgentEvent(path);
      } catch {
        // The change and its event are both saved. The next change finds the note, records nothing
        // twice, and fails with the cause when the note still cannot go.
      }
    },
  });
}
