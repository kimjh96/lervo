// What the hook's error output says when it cannot tell whether a turn stopped (pli_d3935de6), or
// was held (pli_eaab4a96), or judge what a held turn did next (pli_642b0e75).
import { messageText } from "@lervo/message-catalog";

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A first `Stop` could not record that it came. */
export const stoppedTurnUnrecorded = (error: unknown): string =>
  messageText("turn.stoppedUnrecorded", { failure: said(error) });

/** A prompt could not read whether the turn before it stopped. */
export const stoppedTurnUnread = (error: unknown): string =>
  messageText("turn.stoppedUnread", { failure: said(error) });

/** A first `Stop` that held its turn could not record when that turn opened. */
export const heldTurnUnrecorded = (error: unknown): string =>
  messageText("turn.heldUnrecorded", { failure: said(error) });

/** A held turn's last `Stop` could not judge what the turn did after its first. */
export const afterHoldUnjudged = (error: unknown): string =>
  messageText("turn.afterHoldUnjudged", { failure: said(error) });

/** A held turn's last `Stop` could not record that the turn ended. */
export const heldTurnUnended = (error: unknown): string =>
  messageText("turn.heldUnended", { failure: said(error) });

/** A prompt could not read whether it came inside a held turn. */
export const heldTurnUnread = (error: unknown): string =>
  messageText("turn.heldUnread", { failure: said(error) });
