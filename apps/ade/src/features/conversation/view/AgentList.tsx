import { type ReactNode, useEffect, useId, useState } from "react";
import { FormattedMessage } from "react-intl";

import { useDepartingInPlace } from "../../../ui/departing";
import { Presence } from "../../../ui/Presence";
import { useScrollFocus } from "../../../ui/scroll-focus";
import { useItemSpace } from "../../../ui/space";
import { StatusRing } from "../../../ui/StatusRing";
import { AgentMark, useAgentStore } from "../../agents";
import { runningForOf } from "../model/elapsed";
import { type LineAgent, orderedAgents, pinned } from "../model/working-line";
import styles from "./WorkingAgents.module.css";

/** How often the opened list's times move on. */
const TICK_MS = 30_000;

/** One entry of the opened list: an agent's row, in its group, or the divider between groups. */
type Entry =
  | { readonly key: string; readonly agent: LineAgent }
  | { readonly key: "divider"; readonly agent?: undefined };

const entryKey = (entry: Entry) => entry.key;

/**
 * Every agent on the line, the pinned ones first: its mark, name, state, and how long it ran. A row
 * that joins or leaves while the list is open, and the divider between the pinned agents and the
 * rest, open and close their space with their fade, so the list grows and shrinks instead of
 * jumping (ADE motion, "Coming and going", rule 4; audit 11). An agent that moves between the
 * groups leaves one and arrives in the other.
 */
export function AgentList(props: { agents: readonly LineAgent[] }) {
  const now = useNow();
  const known = useAgentStore((store) => store.agents);
  const heading = useId();
  const scrolls = useScrollFocus<HTMLDivElement>();
  const rows = orderedAgents(props.agents);
  const forward = rows.filter(pinned);
  const rest = rows.filter((agent) => !pinned(agent));
  const entries: Entry[] = [
    ...forward.map((agent) => ({ key: `pinned:${agent.agentId}`, agent })),
    ...(forward.length > 0 && rest.length > 0 ? [{ key: "divider" as const }] : []),
    ...rest.map((agent) => ({ key: `rest:${agent.agentId}`, agent })),
  ];
  const shown = useDepartingInPlace(entries, entryKey);
  // The entries the list opens with show at once; one that joins later arrives.
  const [initial, setInitial] = useState(() => new Set(entries.map(entryKey)));
  const present = new Set(entries.map(entryKey));
  if ([...initial].some((key) => !present.has(key)))
    setInitial(new Set([...initial].filter((key) => present.has(key))));
  const row = (agent: LineAgent) => {
    const summary = known.find((candidate) => candidate.agentId === agent.agentId);
    return (
      <p className={styles.item}>
        <StatusRing tone={agent.needsYou ? "attention" : "working"} label={agent.activity}>
          {/* motion: Fixed parts */}
          {summary === undefined ? null : <AgentMark agent={summary} size="sm" />}
        </StatusRing>
        <span className={styles.name}>{agent.name}</span>
        <span className={agent.needsYou ? styles.stateWaits : styles.state}>
          {/* A new state crossfades with the old one in place, as the working line's words do
              (ADE motion, "Changing in place"). */}
          <Presence as="span" fill contentKey={agent.activity}>
            <span className={styles.stateWords}>{agent.activity}</span>
          </Presence>
        </span>
        <span className={styles.time}>
          {/* motion: Fixed parts */}
          {agent.startedAtMs === null ? null : (
            <FormattedMessage
              id="conversation.working.elapsed"
              values={runningForOf(now - agent.startedAtMs)}
            />
          )}
        </span>
      </p>
    );
  };
  return (
    <div ref={scrolls} className={styles.list} role="region" aria-labelledby={heading}>
      <p id={heading} className={styles.heading}>
        <FormattedMessage
          id="conversation.working.listHeading"
          values={{
            working: rows.filter((agent) => !agent.needsYou).length,
            needs: rows.filter((agent) => agent.needsYou).length,
          }}
        />
      </p>
      {shown.map(({ item, leaving }) => (
        <ListEntry key={item.key} arrived={!initial.has(item.key)} leaving={leaving}>
          {item.agent === undefined ? <hr className={styles.divider} /> : row(item.agent)}
        </ListEntry>
      ))}
    </div>
  );
}

/** An entry's place in the list, which opens as it arrives and closes as it leaves. */
function ListEntry(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  // Whether it arrived is read once, when it mounts: the entries already shown stay still.
  const [arrived] = useState(props.arrived);
  const space = useItemSpace<HTMLDivElement>(arrived, props.leaving);
  return (
    <div
      ref={space}
      className={styles.entryRow}
      data-arrived={arrived ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </div>
  );
}

/** The time now, moving on while the list shows, so each agent's time grows. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
