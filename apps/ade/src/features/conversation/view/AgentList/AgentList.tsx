import type { SessionWait } from "@lervo/session-host-contract";
import { useEffect, useState } from "react";
import { useIntl } from "react-intl";
import { useArrivals, useDepartingInPlace } from "@lervo/ui";

import { type RunningTask, waitWords } from "../../../workspaces";
import { type LineAgent, orderedAgents } from "../../model/working-line";
import { AgentEntry } from "../AgentEntry";
import rows from "../agent-list-row.module.css";
import styles from "./AgentList.module.css";
import { LineAgentEntry } from "../LineAgentEntry";
import { TaskEntry } from "../TaskEntry";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;

/** One row of the opened list: an agent, or under it something that runs or that it waits for. */
type Entry =
  | { readonly key: string; readonly kind: "agent"; readonly agent: LineAgent }
  | { readonly key: string; readonly kind: "task"; readonly task: RunningTask }
  | { readonly key: string; readonly kind: "wait"; readonly wait: SessionWait };

const entryKey = (entry: Entry) => entry.key;

/** An agent's rows. They carry its state, so one that moves to another group leaves and arrives. */
function entriesOf(agent: LineAgent): Entry[] {
  const key = `${agent.state}:${agent.agentId}`;
  return [
    { key, kind: "agent", agent },
    ...agent.tasks.map((task) => ({ key: `${key}:${task.id}`, kind: "task" as const, task })),
    ...agent.waits.map((wait) => ({ key: `${key}:${wait.itemId}`, kind: "wait" as const, wait })),
  ];
}

/**
 * Every agent on the line: who needs the owner, then who works, then who only waits, each with its
 * mark, name, state, and how long its turn ran. Under it stand what runs beside its turn and what it
 * waits for. A row that joins or leaves while the list is open opens and closes its space with its
 * fade, so the list grows and shrinks instead of jumping (ADE motion, "Coming and going", rule 4;
 * audit 11).
 */
export function AgentList(props: { agents: readonly LineAgent[] }) {
  const now = useNow();
  const intl = useIntl();
  const agents = orderedAgents(props.agents);
  const entries = agents.flatMap(entriesOf);
  const shown = useDepartingInPlace(entries, entryKey);
  // The entries the list opens with show at once; one that joins later arrives.
  const arrives = useArrivals(entries, entryKey);
  const row = (entry: Entry) => {
    if (entry.kind === "agent") return <AgentEntry agent={entry.agent} now={now} />;
    if (entry.kind === "task") return <TaskEntry task={entry.task} now={now} />;
    return (
      <p className={rows.under}>
        <span className={rows.text}>{entry.wait.title}</span>
        <span className={rows.time}>{waitWords.besideTitle(intl, entry.wait, now)}</span>
      </p>
    );
  };
  return (
    // No visible heading: the line it opens from already names who works, and a count of the rows
    // not needing you also counted a waiting agent (pli_303c6d24).
    <div
      className={styles.list}
      role="region"
      aria-label={intl.formatMessage(
        agents.every((agent) => agent.state === "waiting")
          ? { id: "conversation.status.waitingListLabel" }
          : { id: "conversation.working.listLabel" },
      )}
    >
      {shown.map(({ item, leaving }) => (
        <LineAgentEntry key={item.key} arrived={arrives(item.key)} leaving={leaving}>
          {row(item)}
        </LineAgentEntry>
      ))}
    </div>
  );
}

/** The time now, moving on while the list shows, so each time in it grows. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
