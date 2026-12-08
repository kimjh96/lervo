import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { motion } from "@lervo/design-tokens";
import { reducedMotion, useDepartingInPlace, useItemSpace } from "@lervo/ui";

import { AgentMark } from "./AgentMark";
import styles from "./MarkStack.module.css";

type StackedAgent = Pick<AgentSummary, "agentId" | "displayName" | "mark">;

const agentKey = (agent: StackedAgent) => agent.agentId;

/**
 * Agents' marks in one overlapping group, the first in front (Lervo ADE agents, "Participants and
 * sessions"). The start card's participants, a conversation's header, and a working row in the
 * sidebar all show a group of agents this way. The marks the group shows first arrive with it; an
 * agent that joins later opens its own place and fades in, and one that leaves fades out and
 * closes its place, so the rest of the group slides instead of the whole group crossfading (owner,
 * 2026-11-29). A mark is cut around the next one while any mark after it stays.
 */
export function MarkStack(props: { agents: readonly StackedAgent[] }) {
  const shown = useDepartingInPlace(props.agents, agentKey);
  const [initial] = useState(() => new Set(props.agents.map(agentKey)));
  return (
    <span className={styles.marks}>
      {shown.map(({ item: agent, leaving }, index) => (
        <StackedMark
          key={agent.agentId}
          arrived={!initial.has(agent.agentId)}
          leaving={leaving}
          cut={shown.slice(index + 1).some((later) => !later.leaving)}
        >
          <AgentMark agent={agent} size="sm" />
        </StackedMark>
      ))}
    </span>
  );
}

/** One mark's place in the group, which opens as it arrives and closes as it leaves. */
function StackedMark(props: {
  arrived: boolean;
  leaving: boolean;
  cut: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLSpanElement>(props.arrived, props.leaving, "inline");
  useCutMove(space, props.cut);
  return (
    <span
      ref={space}
      className={styles.mark}
      data-cut={props.cut ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </span>
  );
}

/** The radius of a mark's cut as painted now, a running move included. */
const cutOf = (mark: Element) => getComputedStyle(mark).getPropertyValue("--mark-cut");

/**
 * Moves a mark's cut from where it is to where the stylesheet puts it, on the clock of the place
 * beside it: over `enter` as the next mark arrives or comes back, and over `leave` as the last one
 * after it leaves, on the fade easing, as `useItemSpace` moves that place. A CSS transition moved
 * it before, and a transition that turns back runs only as long as it had run, so a mark that came
 * back while it left had its cut open ahead of its place and its fade (pli_15a486e7). Nothing
 * moves on the first paint or under reduced motion.
 */
function useCutMove(mark: RefObject<HTMLElement | null>, cut: boolean) {
  const settled = useRef<string | null>(null);
  const move = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const element = mark.current;
    if (element === null) return;
    const from = move.current?.playState === "running" ? cutOf(element) : settled.current;
    move.current?.cancel();
    move.current = null;
    const to = cutOf(element);
    settled.current = to;
    if (from === null || from === to || reducedMotion() || typeof element.animate !== "function")
      return;
    move.current = element.animate([{ "--mark-cut": from }, { "--mark-cut": to }], {
      duration: cut ? motion.enterMs : motion.leaveMs,
      easing: motion.fadeEasing,
    });
  }, [mark, cut]);
}
