import { type ReactNode, useState } from "react";
import { FormattedMessage } from "react-intl";

import { useDepartingInPlace } from "../../../ui/departing";
import { useItemSpace } from "../../../ui/space";
import type { LineAgent } from "../model/working-line";
import { LinePresence } from "./LinePresence";
import styles from "./WorkingAgents.module.css";

/**
 * The agents named on the line. One that joins opens its place and fades in, and one that leaves
 * fades out and closes its place, so the others slide instead of the line jumping (ADE motion,
 * "Coming and going"); the comma before the last name goes with it.
 */
export function Named(props: { agents: readonly LineAgent[]; measuring: boolean }) {
  const departing = useDepartingInPlace(props.agents, agentIdOf);
  // The entries the line first shows take their places at once. An agent drops out of that first
  // set once it leaves, so one that starts again later arrives like any other (Orin, 2026-12-04).
  const [initial, setInitial] = useState(() => new Set(props.agents.map(agentIdOf)));
  const present = new Set(props.agents.map(agentIdOf));
  if ([...initial].some((id) => !present.has(id)))
    setInitial(new Set([...initial].filter((id) => present.has(id))));
  const shown = props.measuring
    ? props.agents.map((item) => ({ item, leaving: false }))
    : departing;
  const last = shown.filter((entry) => !entry.leaving).at(-1)?.item.agentId;
  return shown.map(({ item: agent, leaving }) => (
    <NamedEntry
      key={agent.agentId}
      arrived={!initial.has(agent.agentId) && !props.measuring}
      leaving={leaving}
    >
      <LinePresence measuring={props.measuring} contentKey={`${agent.needsYou}${agent.activity}`}>
        <span className={agent.needsYou ? styles.waits : styles.works}>
          {/* motion: Fixed parts */}
          {agent.needsYou ? <span className={styles.attention} aria-hidden="true" /> : null}
          <FormattedMessage
            id="conversation.working.agent"
            values={{ name: agent.name ?? "", activity: agent.activity }}
          />
        </span>
      </LinePresence>
      <LinePresence measuring={props.measuring}>
        {leaving || agent.agentId === last ? null : (
          <span className={styles.comma}>
            <FormattedMessage id="conversation.working.comma" />
          </span>
        )}
      </LinePresence>
    </NamedEntry>
  ));
}

/**
 * One agent's place on the line, as a mark's place in a group: an arrival opens its width from
 * nothing as it fades in, and a leaving one fades out as its width closes, so the entries beside
 * it slide (ADE motion, "Coming and going" and "Space"; craft rules, 26).
 */
function NamedEntry(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  // Whether it arrived is read once, when it mounts: the entries already shown stay still.
  const [arrived] = useState(props.arrived);
  const space = useItemSpace<HTMLSpanElement>(arrived, props.leaving, "inline");
  return (
    <span
      ref={space}
      className={styles.entry}
      data-arrived={arrived ? "" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </span>
  );
}

const agentIdOf = (agent: LineAgent): string => agent.agentId;
