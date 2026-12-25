// Opening a hosted stream decoder inside a running turn: the session host moved the session's
// decoder off a replaced core at a line boundary (pli_394cf43f), so the new decoder starts where
// the provider's output stands, not at a turn's start.

/** A stream decoder that can start inside a turn that runs. */
export interface HostedTurnResuming {
  /**
   * The turn runs: a stop asks the provider to stop it, the turn's next output does not start it
   * again, and a message's whole copy after its streamed text is not shown a second time.
   */
  resumeTurn(): void;
}

/** Whether a decoder can start inside a running turn. */
export function resumesTurns(decoder: object): decoder is HostedTurnResuming {
  return typeof (decoder as Partial<HostedTurnResuming>).resumeTurn === "function";
}
