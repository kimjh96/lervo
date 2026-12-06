// Work the conversation's agents left running after their turns (Lervo ADE rooms, "The working
// line").
import type { SessionBackground } from "../../workspaces/model";

type Task = SessionBackground["tasks"][number];

/** One agent's work in the background, as the expanded list shows it. */
export interface AgentBackground {
  readonly agentId: string;
  readonly name: string;
  readonly tasks: readonly Task[];
  /** Output was lost since the provider's report, so the list may be out of date. */
  readonly unconfirmed: boolean;
}

/** Whose work runs in the background, which the status line names and its opened list shows. */
export interface BackgroundLine {
  /** Every agent with work in the background, in the conversation's order. */
  readonly agents: readonly AgentBackground[];
}

/**
 * The work in the background of the agents the line can name, or null when none runs. An agent
 * whose turn runs shows only its turn, since working wins, and one the shown team does not name
 * stays off, as on the rest of the line.
 */
export function backgroundLineOf(
  agents: readonly {
    readonly agentId: string;
    readonly name: string | null;
    readonly working: boolean;
    readonly background: SessionBackground | undefined;
  }[],
): BackgroundLine | null {
  const shown = agents.flatMap(({ agentId, name, working, background }) =>
    name === null || working || background === undefined || background.tasks.length === 0
      ? []
      : [
          {
            agentId,
            name,
            tasks: background.tasks,
            unconfirmed: background.unconfirmed === true,
          },
        ],
  );
  if (shown.length === 0) return null;
  return { agents: shown };
}
