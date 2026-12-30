// What a provider's transcript can tell of skills, apart from the code that reads one: whoever reads
// recorded usage needs it too, and the hook runtime carries no transcript parsing (ADR-0542).
const TRANSCRIPT_NAMES_SKILLS: ReadonlyMap<unknown, boolean> = new Map([
  ["claude", true],
  ["codex", false],
]);

/** Whether a provider's transcript names the skills a turn used; undefined for another provider. */
export const transcriptNamesSkills = (provider: unknown): boolean | undefined =>
  TRANSCRIPT_NAMES_SKILLS.get(provider);
