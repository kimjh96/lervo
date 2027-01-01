import { useEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { motion } from "@lervo/design-tokens";
import { Presence, useViewArrives } from "@lervo/ui";

import { useWaitClock } from "../../../workspaces";
import {
  contentKey,
  type LineContent,
  lineContentOf,
  type LinePause,
  pausedOnly,
} from "../../model/line-content";
import type { LineAgent } from "../../model/working-line";
import { lineWords } from "../messages";
import styles from "./StatusLine.module.css";
import { StatusAnnouncement } from "../StatusAnnouncement";
import { StatusLineRow } from "../StatusLineRow";

/**
 * The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06 and
 * 2026-12-07): one dot that says the line's state, then one sentence of clauses that change on one
 * clock. It has two moving parts and no more: the whole line comes and goes, and the sentence's
 * clauses change. The dot stays in its place while the line shows, as agents come and go, and only
 * its color and breath change. Where two agents or more are on it, or something runs beside a turn
 * or is waited for, pressing it opens one list of everyone above it.
 * While the conversation around it fades in, it says what it said as the fade began.
 */
export function StatusLine(latest: {
  agents: readonly LineAgent[];
  /** The loop the agents stand stopped in, shown while nothing else is on the line. */
  pause: LinePause | null;
}) {
  const intl = useIntl();
  const props = useStill(latest, useViewArrives());
  const now = useWaitClock(props.agents.flatMap((agent) => agent.waits));
  const words = useMemo(() => lineWords(intl, now), [intl, now]);
  const content = useHeld(lineContentOf(props.agents, props.pause, words));
  return (
    <div className={styles.place}>
      <span className={styles.announce} role="status">
        <StatusAnnouncement
          agents={props.agents}
          pause={content !== null && pausedOnly(content) ? props.pause : null}
        />
      </span>
      <Presence>
        {content === null ? null : <StatusLineRow content={content} agents={props.agents} />}
      </Presence>
    </div>
  );
}

/** The `value`, or, for as long as it must stand `still`, the one it had as that began. */
function useStill<Value>(value: Value, still: boolean): Value {
  const [kept, setKept] = useState({ value, still });
  if (kept.still !== still) setKept({ value, still });
  return still && kept.still ? kept.value : value;
}

/**
 * The line holds what it last said until it has had nothing to say for `motion.duration.wait`:
 * between two agents' turns the records pass through nothing for a moment, and that moment is not
 * a state of the line (ADE motion, "Waiting").
 */
function useHeld(content: LineContent | null): LineContent | null {
  const key = content === null ? null : contentKey(content);
  const [held, setHeld] = useState({ key, content });
  const [expired, setExpired] = useState(content === null);
  if (key !== null && key !== held.key) setHeld({ key, content });
  if (key !== null && expired) setExpired(false);
  useEffect(() => {
    if (key !== null) return;
    const timer = setTimeout(() => setExpired(true), motion.waitMs);
    return () => clearTimeout(timer);
  }, [key]);
  if (content !== null) return content;
  return expired ? null : held.content;
}
