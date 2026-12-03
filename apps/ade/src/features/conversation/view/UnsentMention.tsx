import { type CSSProperties, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FormattedMessage, useIntl } from "react-intl";

import { motion } from "../../../design/generated/motion";
import { sizes } from "../../../design/generated/sizes";
import { useDismiss } from "../../../ui/dismiss";
import { Presence } from "../../../ui/Presence";
import { useAgentStore } from "../../agents";
import styles from "./UnsentMention.module.css";

/** How far below the name its popover hangs (`space.6`). */
const GAP = sizes.space["6"];

/**
 * A team agent's @Name in an agent's message that no work record backs, so the name called nobody
 * (rule_5a63f674): the same pill as a backed mention in the failed color, at Mira's measured tint.
 * Pressing it, or resting on it a moment, opens a small popover that says the name was not sent
 * and why; Escape, a press outside, or leaving it closes it, and focus goes back to the name.
 */
export function UnsentMention(props: { name: string; to: string; from: string | null }) {
  const intl = useIntl();
  const agents = useAgentStore((store) => store.agents);
  const nameOf = (agentId: string | null) =>
    agents.find((agent) => agent.agentId === agentId)?.displayName ??
    intl.formatMessage({ id: "conversation.mention.someAgent" });
  const to = nameOf(props.to);
  const from = nameOf(props.from);
  const pill = useRef<HTMLSpanElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    if (resting.current !== null) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(() => settle, []);
  const open = () => {
    settle();
    const box = pill.current?.getBoundingClientRect();
    if (box !== undefined) setAt({ top: box.bottom + GAP, left: box.left });
  };
  const close = () => {
    settle();
    setAt(null);
  };
  const later = (then: () => void) => {
    settle();
    resting.current = setTimeout(then, motion.waitMs);
  };
  useDismiss([pill, popover], at !== null, () => {
    close();
    pill.current?.focus();
  });
  return (
    <>
      <span
        ref={pill}
        role="button"
        tabIndex={0}
        className={styles.unsent}
        aria-expanded={at !== null}
        aria-label={intl.formatMessage({ id: "conversation.mention.notSentLabel" }, { to })}
        onClick={() => (at === null ? open() : close())}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (at === null) open();
          else close();
        }}
        onPointerEnter={() => (at === null ? later(open) : settle())}
        onPointerLeave={() => (at === null ? settle() : later(close))}
      >
        {props.name}
      </span>
      {createPortal(
        <div
          className={styles.place}
          style={at === null ? undefined : ({ top: at.top, left: at.left } as CSSProperties)}
        >
          <Presence arrival="rise">
            {at === null ? null : (
              <div
                ref={popover}
                role="dialog"
                className={styles.popover}
                onPointerEnter={settle}
                onPointerLeave={() => later(close)}
              >
                <p className={styles.caption}>
                  <FormattedMessage id="conversation.mention.notSent" />
                </p>
                <p className={styles.why}>
                  <FormattedMessage id="conversation.mention.notSentWhy" values={{ from, to }} />
                </p>
              </div>
            )}
          </Presence>
        </div>,
        document.body,
      )}
    </>
  );
}
