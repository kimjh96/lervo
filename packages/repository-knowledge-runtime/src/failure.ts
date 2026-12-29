/** A resident's own finding about one of its steps; the message is Lervo's own (ADR-0465). */
export class ResidentStepError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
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
