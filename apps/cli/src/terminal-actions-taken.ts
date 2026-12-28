// The kinds of consequential action a session's calls named, whose rules a start that emptied the
// context gives back (ADR-1078). Without them the next commit, push, or hand-over is held for rules
// the session already followed, and the agent sends the whole call again. Pure: the session's state
// keeps the kinds, and the start's part handlers print their rules.
import {
  KNOWLEDGE_RULE_ACTIONS,
  type KnowledgeConsequentialAction,
  type KnowledgeDeliveryTrigger,
} from "@lervo/repository-knowledge";

/** What a session's state keeps of them. */
export interface ActionsTaken {
  /**
   * Each kind of consequential action the session's calls named, held or run, once, in the order
   * first named. The kinds are few, so the list bounds itself. An emptied context keeps it.
   */
  actionsTaken?: KnowledgeConsequentialAction[];
}

/** `session` with the kinds of action `triggers` name; the same object when none is new. */
export function withActionsTaken<Session extends ActionsTaken>(
  session: Session,
  triggers: readonly KnowledgeDeliveryTrigger[],
): Session {
  const before = session.actionsTaken ?? [];
  const named = triggers.flatMap((each) => (each.kind === "action" ? [each.action] : []));
  const taken = [...new Set([...before, ...named])];
  return taken.length === before.length ? session : { ...session, actionsTaken: taken };
}

/** The kinds a stored state names; one this CLI does not know is left out. */
export function actionsTakenField(value: unknown): ActionsTaken {
  if (!Array.isArray(value)) return {};
  const known = KNOWLEDGE_RULE_ACTIONS.filter(
    (action): action is KnowledgeConsequentialAction => action !== "edit",
  );
  const actionsTaken = known.filter((action) => value.includes(action));
  return actionsTaken.length === 0 ? {} : { actionsTaken };
}
