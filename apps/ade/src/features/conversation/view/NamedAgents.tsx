import { type ReactNode, useState } from "react";
import { FormattedMessage } from "react-intl";

import { useDepartingInPlace } from "../../../ui/departing";
import { changingMs, leavingMs } from "../../../ui/reduced-motion";
import { useItemSpace } from "../../../ui/space";
import type { LineAgent } from "../model/working-line";
import { LinePresence } from "./LinePresence";
import styles from "./WorkingAgents.module.css";

/**
 * The agents named on the line. One that joins opens its place and fades in, and one that leaves
 * fades out and closes its place, so the others slide instead of the line jumping (ADE motion,
 * "Coming and going"). Each comma belongs to an entry and leaves with it (ADE motion, rule 6).
 */
export function Named(props: { agents: readonly LineAgent[]; measuring: boolean }) {
  const departing = useDepartingInPlace(props.agents, agentIdOf, fadeThenCloseMs);
  // The entries the line first shows take their places at once. An agent drops out of that first
  // set once it leaves, so one that starts again later arrives like any other (Orin, 2026-12-04).
  const [initial, setInitial] = useState(() => new Set(props.agents.map(agentIdOf)));
  const present = new Set(props.agents.map(agentIdOf));
  if ([...initial].some((id) => !present.has(id)))
    setInitial(new Set([...initial].filter((id) => present.has(id))));
  const shown = props.measuring
    ? props.agents.map((item) => ({ item, leaving: false }))
    : departing;
  const commas = commasOf(shown);
  return shown.map(({ item: agent, leaving }, index) => (
    <NamedEntry
      key={agent.agentId}
      arrived={!initial.has(agent.agentId) && !props.measuring}
      leaving={leaving}
      comma={commas[index] ?? null}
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
    </NamedEntry>
  ));
}

/** Where an entry's comma stands: before its name, after it, or nowhere. */
export type CommaSide = "before" | "after" | null;

/**
 * The comma each entry holds, so a leaving entry takes exactly one comma next to it and the
 * entries that stay keep one between each two (ADE motion, rule 6). An entry that stays holds the
 * comma before it, unless it is the first to stay. A leaving entry holds the comma before it when
 * an entry that stays comes before it, and otherwise the one after it, when one stays after it.
 * The comma a leaving first entry takes was the next entry's, which gives it up in the same frame:
 * it stands in the same place, so nothing moves.
 */
export function commasOf(shown: readonly { readonly leaving: boolean }[]): CommaSide[] {
  const firstStaying = shown.findIndex((entry) => !entry.leaving);
  const lastStaying = shown.findLastIndex((entry) => !entry.leaving);
  return shown.map((entry, index) => {
    if (!entry.leaving) return index === firstStaying ? null : "before";
    if (firstStaying >= 0 && firstStaying < index) return "before";
    return lastStaying > index ? "after" : null;
  });
}

/**
 * One agent's place on the line, as a mark's place in a group: an arrival opens its width from
 * nothing as it fades in, and a leaving one fades out as its width closes, so the entries beside
 * it slide (ADE motion, "Coming and going" and "Space"; craft rules, 26). A leaving entry and its
 * comma fade together in place over `change`, and only then does its place close over `leave`, so
 * nothing clips words that still show (ADE motion, principle 12, rule 6; Mira, 2026-12-06).
 */
function NamedEntry(props: {
  arrived: boolean;
  leaving: boolean;
  comma: CommaSide;
  children: ReactNode;
}) {
  // Whether it arrived is read once, when it mounts: the entries already shown stay still.
  const [arrived] = useState(props.arrived);
  const space = useItemSpace<HTMLSpanElement>(arrived, props.leaving, "inline", true);
  const comma = (
    <span className={styles.comma}>
      <FormattedMessage id="conversation.working.comma" />
    </span>
  );
  return (
    <span
      ref={space}
      className={styles.entry}
      data-arrived={arrived ? "" : undefined}
      data-entry=""
      aria-hidden={props.leaving ? true : undefined}
    >
      {/* motion: Separators */}
      {props.comma === "before" ? comma : null}
      {props.children}
      {/* motion: Separators */}
      {props.comma === "after" ? comma : null}
    </span>
  );
}

const agentIdOf = (agent: LineAgent): string => agent.agentId;

/** How long a leaving entry stays: its fade in place, then its place closing. */
const fadeThenCloseMs = () => changingMs() + leavingMs();
