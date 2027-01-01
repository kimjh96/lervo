// The one answer of a provider session start: its sections in reading order, within what the
// provider shows whole (ADR-0919).
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import {
  keepOmittedStart,
  omittedStartPath,
  type OmittedStartSession,
} from "./session-start-omitted.js";
import {
  fitStartSections,
  startKnowledgeRoom,
  type StartSection,
} from "./session-start-sections.js";
import { WORKSTREAM_NOT_INSPECTED } from "./terminal-degraded-context.js";
import { answerLimit } from "./terminal-knowledge-reading.js";
import type { NewInstructionsNotice } from "./terminal-new-instructions.js";
import type { TerminalSessionStart } from "./terminal-session-start.js";
import {
  START_FAILURES_NAME,
  startFailureLines,
  type TerminalStartFailure,
} from "./terminal-start-failures.js";

/** The start's sections in reading order: the agent's own state, the base block, then its room. */
export function startSections(
  resumed: readonly StartSection[] | null,
  base: TerminalSessionStart | null,
  room: readonly StartSection[] | null,
  failures: readonly TerminalStartFailure[],
  instructions: NewInstructionsNotice | null,
): StartSection[] {
  // The restored plan says how current it is, so the headline's own caveat goes (ADR-0726).
  const showsPlan = resumed?.some((section) => section.kind === "plan") === true;
  const repository = (base?.repository ?? []).filter(
    (line) => !(showsPlan && line === WORKSTREAM_NOT_INSPECTED),
  );
  const section = (
    kind: StartSection["kind"],
    name: string,
    text: string | null,
  ): StartSection[] => (text === null ? [] : [{ kind, name, text }]);
  return [
    ...(resumed ?? []),
    ...section(
      "failures",
      START_FAILURES_NAME,
      startFailureLines([...failures, ...(base?.failures ?? [])]),
    ),
    ...section("epoch", "the base context", base?.epoch ?? null),
    ...section(
      "repository",
      "the repository's publication policy and workstream headline",
      repository.length === 0 ? null : repository.join("\n\n"),
    ),
    ...section("knowledge", "knowledge", base?.knowledge ?? null),
    ...section("new_instructions", NEW_INSTRUCTIONS_NAME, instructions?.text ?? null),
    ...(room ?? []),
  ];
}

/** What a start's notice calls the new instructions it had no room for. */
const NEW_INSTRUCTIONS_NAME = "instructions written since this folder's commit";

/** Where the text a start left out is, as its notice says it. */
const TEXT_NOT_KEPT = "Lervo could not keep their text (session_start_omitted_unwritten).";
const textKeptAt = (session: OmittedStartSession) =>
  `Read them in ${omittedStartPath(session)} when you need them.`;

/** The characters a start's knowledge may take, so that either notice of what is left out fits. */
export const startKnowledgeLimit = (
  session: OmittedStartSession & { readonly provider: TerminalIntegrationProvider },
): number =>
  startKnowledgeRoom(answerLimit(session.provider), [TEXT_NOT_KEPT, textKeptAt(session)]);

/**
 * The answer within the provider's limit (ADR-0919). What it leaves out is kept in the session's
 * own file, which the answer names; when that write fails, the answer says so instead.
 */
export async function startAnswer(
  provider: TerminalIntegrationProvider,
  input: { providerSessionId: string },
  evidenceRoot: string | null,
  sections: readonly StartSection[],
): Promise<string> {
  const limit = answerLimit(provider);
  if (evidenceRoot === null) return fitStartSections(sections, limit, TEXT_NOT_KEPT).text;
  const session = { evidenceRoot, provider, providerSessionId: input.providerSessionId };
  const fitted = fitStartSections(sections, limit, textKeptAt(session));
  const kept = await keepOmittedStart(session, fitted.omitted, new Date()).then(
    () => true,
    () => false,
  );
  return kept || fitted.omitted.length === 0
    ? fitted.text
    : fitStartSections(sections, limit, TEXT_NOT_KEPT).text;
}
