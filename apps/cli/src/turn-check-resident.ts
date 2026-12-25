// The resident's ports for checking again after a turn that ended unchecked (#819): the waits
// file the `Stop` hook writes, the conversation's check, and timers that never hold the process.
import { reconcileWaitingSession } from "./conversation-turn-reconciliation.js";
import type { TurnCheckRetryPorts } from "./turn-check-retry.js";
import {
  clearTurnCheckWait,
  holdTurnCheckWaitUntilResumed,
  turnCheckWaitOf,
} from "./turn-check-waits.js";

export function residentTurnChecks(path: string): Omit<TurnCheckRetryPorts, "deliver"> {
  return {
    wait: (sessionId) => turnCheckWaitOf(path, sessionId),
    clear: (sessionId) => clearTurnCheckWait(path, sessionId),
    holdUntilResumed: (sessionId) => holdTurnCheckWaitUntilResumed(path, sessionId),
    reconcile: (sessionId) => reconcileWaitingSession(sessionId),
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}
