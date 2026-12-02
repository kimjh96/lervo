// Work the conversation's agents left running after their turns (Lervo ADE rooms, "The working
// line").
import type { SessionBackground } from "../../workspaces/model";

type Task = SessionBackground["tasks"][number];
type Kind = Task["kind"];

/** One agent's work in the background, as the expanded list shows it. */
export interface AgentBackground {
  readonly agentId: string;
  readonly name: string;
  readonly tasks: readonly Task[];
  /** Output was lost since the provider's report, so the list may be out of date. */
  readonly unconfirmed: boolean;
}

/** What the working line's quiet part says, and what its list shows when opened. */
export interface BackgroundLine {
  /** Every agent with work in the background, in the conversation's order. */
  readonly agents: readonly AgentBackground[];
  /** How many tasks of each kind run, over all of them, in a fixed order. */
  readonly counts: readonly { readonly kind: Kind; readonly count: number }[];
}

const KINDS: readonly Kind[] = ["command", "subagent", "monitor", "other"];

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
  const counts = KINDS.map((kind) => ({
    kind,
    count: shown.reduce(
      (total, agent) => total + agent.tasks.filter((task) => task.kind === kind).length,
      0,
    ),
  })).filter((entry) => entry.count > 0);
  return { agents: shown, counts };
}

/**
 * Names as the line groups them (Lervo ADE rooms, "The working line"): up to three, and past that
 * the first two and how many more.
 */
export function groupedNames<Name>(names: readonly Name[]): {
  readonly shown: readonly Name[];
  readonly more: number;
} {
  return names.length <= 3
    ? { shown: names, more: 0 }
    : { shown: names.slice(0, 2), more: names.length - 2 };
}
