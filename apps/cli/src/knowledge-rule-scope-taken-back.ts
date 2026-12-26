/** What the CLI says about a derived scope taken back (ADR-0994), one sentence for each place. */
export const SCOPE_TAKEN_BACK = {
  /** `rules show`, by who took it back. */
  byOwner: "How: the owner took a derived scope back; this text is not derived again.",
  byLervo: (ruleId: string, decidedAt: string) =>
    `How: Lervo took a derived scope back, ${decidedAt.slice(0, 16).replace("T", " ")}Z; its resident does not derive this text again. Decide it again with lervo knowledge rules derive ${ruleId} --provider <codex|claude>.`,
  /** Intake, when the scope was taken back while it was derived. */
  duringIntake: (reasons: string) =>
    `scope: not placed${reasons}; the scope was taken back while it was derived, so the rule applies where its text says\n`,
  /** `rules derive`, when the scope was taken back while it was derived. */
  duringDerivation: (ruleId: string) =>
    `The scope of owner rule ${ruleId} was taken back while it was derived, so the new decision was not stored. The rule applies where its text says; lervo knowledge rules show ${ruleId} says who took the scope back.\n`,
} as const;
