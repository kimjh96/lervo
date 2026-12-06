import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, useState } from "react";
import { useIntl } from "react-intl";

import { useDepartingInPlace } from "../../../ui/departing";
import { Presence } from "../../../ui/Presence";
import { useItemSpace } from "../../../ui/space";
import { AgentMark } from "./AgentMark";
import styles from "./MarkStack.module.css";

type StackedAgent = Pick<AgentSummary, "agentId" | "displayName" | "mark">;

/** A place in the group: an agent's mark, or the count of the agents it does not show. */
type Place = { readonly agent: StackedAgent } | { readonly more: number };

/** The count's key, which no agent ID takes, so it keeps one place while its number changes. */
const MORE = "more";

const placeKey = (place: Place) => ("agent" in place ? place.agent.agentId : MORE);

/**
 * Agents' marks in one overlapping group, the first in front (Lervo ADE agents, "Participants and
 * sessions"). The start card's participants, a conversation's header, and a working row in the
 * sidebar all show a group of agents this way. The marks the group shows first arrive with it; an
 * agent that joins later opens its own place and fades in, and one that leaves fades out and
 * closes its place, so the rest of the group slides instead of the whole group crossfading (owner,
 * 2026-11-29). With `more`, a count after the marks, such as "+2", stands for the agents the group
 * does not show: plain figures rather than another circle, so it reads as a number and not as a
 * person (Mira, 2026-12-06). It comes and goes as a mark does, and a new number crossfades in its
 * place.
 */
export function MarkStack(props: { agents: readonly StackedAgent[]; more?: number }) {
  const more = props.more ?? 0;
  const places: Place[] = [
    ...props.agents.map((agent) => ({ agent })),
    ...(more > 0 ? [{ more }] : []),
  ];
  const shown = useDepartingInPlace(places, placeKey);
  const [initial] = useState(() => new Set(places.map(placeKey)));
  return (
    <span className={styles.marks}>
      {shown.map(({ item: place, leaving }) => (
        <StackedMark
          key={placeKey(place)}
          count={!("agent" in place)}
          arrived={!initial.has(placeKey(place))}
          leaving={leaving}
        >
          <PlaceContent place={place} />
        </StackedMark>
      ))}
    </span>
  );
}

/**
 * What a place shows. A place keeps its kind, a mark or the count, by its key, so it never turns
 * from one into the other; only the place comes and goes, as its space opens and closes. A new
 * count crossfades in its place.
 */
function PlaceContent(props: { place: Place }) {
  const intl = useIntl();
  const { place } = props;
  if ("agent" in place) return <AgentMark agent={place.agent} size="sm" />;
  return (
    <Presence as="span" contentKey={String(place.more)} enterOnMount={false}>
      {intl.formatMessage({ id: "agents.more" }, { count: place.more })}
    </Presence>
  );
}

/**
 * One place in the group, a mark's or the count's, which opens as it arrives and closes as it
 * leaves. The count is hidden from assistive technology: the group's owner names every agent.
 */
function StackedMark(props: {
  count: boolean;
  arrived: boolean;
  leaving: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLSpanElement>(props.arrived, props.leaving, "inline");
  return (
    <span
      ref={space}
      className={props.count ? styles.count : styles.mark}
      data-arrived={props.arrived ? "" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving || props.count ? true : undefined}
    >
      {props.children}
    </span>
  );
}
