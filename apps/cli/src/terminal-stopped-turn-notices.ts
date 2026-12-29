// What the hook's error output says when it cannot tell whether a turn stopped (pli_d3935de6).
import { messageText } from "@lervo/message-catalog";

const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A first `Stop` could not record that it came. */
export const stoppedTurnUnrecorded = (error: unknown): string =>
  messageText("turn.stoppedUnrecorded", { failure: said(error) });

/** A prompt could not read whether the turn before it stopped. */
export const stoppedTurnUnread = (error: unknown): string =>
  messageText("turn.stoppedUnread", { failure: said(error) });
