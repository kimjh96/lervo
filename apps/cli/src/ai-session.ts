// Whether a command runs in an AI's session, told by the variables such a session sets. The commit
// gate asks it in TypeScript and Lervo's Git hooks ask it in the shell, where no `lervo` may answer,
// so both read the one list here. A person's plain terminal sets none of them, and Lervo's own
// commits clear them.
import { PROVIDER_SESSION_VARIABLES } from "./terminal-open-turns.js";

/** The variables an AI's session sets: an agent's own, and each provider's. */
const AI_SESSION_VARIABLES = [
  "LERVO_AGENT_ID",
  ...PROVIDER_SESSION_VARIABLES.map(([, variable]) => variable),
] as const;

/** Whether the command runs in an AI's session: an agent's, or any provider's. */
export function aiSession(environment: NodeJS.ProcessEnv): boolean {
  return AI_SESSION_VARIABLES.some((variable) => (environment[variable] ?? "") !== "");
}

/** The same question as a POSIX shell test, for a hook script. */
export const AI_SESSION_SHELL_TEST = `[ -n "${AI_SESSION_VARIABLES.map((variable) => `\${${variable}:-}`).join("")}" ]`;
