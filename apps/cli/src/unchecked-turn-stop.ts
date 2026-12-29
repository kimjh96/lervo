// What a `Stop` leaves about a turn that ended unchecked when its wait could not be written
// (ADR-0981): the repository's record of such turns, else a line in the hook's error output. A
// served hook's process writes to the host's log, so the line goes through the hook's own output.
import { deferralCode } from "./claim-deferral.js";
import { undroppedTurnMessage, unkeptTurnMessage } from "./reconciliation-message.js";
import {
  clearUncheckedTurn,
  keepUncheckedTurn,
  UNCHECKED_TURN_UNRECORDED,
} from "./unchecked-turn-record.js";

/**
 * Keeps a `Stop`'s turn that ended unchecked and left no wait where the attention report shows it,
 * and drops the session's kept turn once a turn end is checked. When either cannot be done, the
 * hook's error output says so. It never throws.
 */
export async function noteUncheckedTurn(
  turn: { readonly providerSessionId: string; readonly workingDirectory: string },
  { unverified, unrecorded }: { readonly unverified?: string; readonly unrecorded?: string },
  stderr: (message: string) => void,
): Promise<void> {
  const { providerSessionId: sessionId, workingDirectory } = turn;
  const now = new Date();
  if (unverified === undefined) {
    try {
      await clearUncheckedTurn(workingDirectory, sessionId, now);
    } catch (error) {
      const undropped = deferralCode(error, UNCHECKED_TURN_UNRECORDED);
      stderr(`${undroppedTurnMessage(sessionId, undropped)}\n`);
    }
    return;
  }
  if (unrecorded === undefined) return;
  try {
    await keepUncheckedTurn(workingDirectory, { sessionId, code: unverified, unrecorded }, now);
  } catch (error) {
    const unkept = deferralCode(error, UNCHECKED_TURN_UNRECORDED);
    stderr(`${unkeptTurnMessage(sessionId, unverified, unrecorded, unkept)}\n`);
  }
}
