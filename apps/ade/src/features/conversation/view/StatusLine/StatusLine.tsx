import { useEffect, useMemo, useState } from "react";
import { useIntl } from "react-intl";
import { motion } from "@lervo/design-tokens";
import { Presence } from "@lervo/ui";

import type { BackgroundLine } from "../../model/background-line";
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
import { StatusAnnouncement } from "../StatusAnnouncement/StatusAnnouncement";
import { StatusLineRow } from "../StatusLineRow/StatusLineRow";

/**
 * The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06 and
 * 2026-12-07): one dot that says the line's state, then one sentence of clauses that change on one
 * clock. It has two moving parts and no more: the whole line comes and goes, and the sentence's
 * clauses change. The dot stays in its place while the line shows, as agents come and go, and only
 * its color and breath change. Where two agents or more, or work left in the background, are on
 * it, pressing it opens one list of everyone above it.
 */
export function StatusLine(props: {
  agents: readonly LineAgent[];
  background: BackgroundLine | null;
  /** The loop the agents stand stopped in, shown while nothing else is on the line. */
  pause: LinePause | null;
}) {
  const intl = useIntl();
  const words = useMemo(() => lineWords(intl), [intl]);
  const content = useHeld(lineContentOf(props.agents, props.background, props.pause, words));
  return (
    <div className={styles.place}>
      <span className={styles.announce} role="status">
        <StatusAnnouncement
          agents={props.agents}
          pause={content !== null && pausedOnly(content) ? props.pause : null}
        />
      </span>
      <Presence>
        {content === null ? null : (
          <StatusLineRow content={content} agents={props.agents} background={props.background} />
        )}
      </Presence>
    </div>
  );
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
