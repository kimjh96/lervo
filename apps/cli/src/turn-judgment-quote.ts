// ADR-0744: a notice that quotes a judged turn names where the turn ran, from its judgment entry,
// so the quote can be traced after the session's transcript is gone.
import type { TurnJudgmentSession } from "@lervo/repository-knowledge-runtime";

/** Where a judged turn ran, as its entry recorded it; said as unknown when it did not. */
export function judgedTurnPlace(session: TurnJudgmentSession | null | undefined): string {
  if (session === null || session === undefined) return "session and conversation not recorded";
  const conversation =
    session.conversationId === null
      ? "no Lervo conversation"
      : `conversation ${session.conversationId}`;
  return `session ${session.id}, ${conversation}`;
}
