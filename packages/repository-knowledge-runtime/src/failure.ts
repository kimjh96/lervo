/** What a resident says of its own steps, each with what it is about. */
const RESIDENT_STEP_TEXT = {
  /** The timer refused a deadline that would have fired at once, again and again (ADR-0602). */
  resident_deadline_in_past: (deadline: string) =>
    `The resident's ${deadline} deadline came back in the past.`,
  agent_memory_step_unkept: (step: string, why = "unknown") =>
    `Lervo could not keep the outcome of the memory step ${step}: ${why}.`,
};

/** A resident's own finding about one of its steps; the message is Lervo's own (ADR-0465). */
export class ResidentStepError extends Error {
  constructor(
    readonly code: keyof typeof RESIDENT_STEP_TEXT,
    about: string,
    why?: string,
  ) {
    super(RESIDENT_STEP_TEXT[code](about, why));
    this.name = "ResidentStepError";
  }
}

export class KnowledgeConvergenceRuntimeError extends Error {
  constructor(
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(`Knowledge convergence requires recovery: ${code}.`, options);
    this.name = "KnowledgeConvergenceRuntimeError";
  }
}
