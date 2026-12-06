import { useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { motion } from "../../../design/generated/motion";
import { Popover, usePopover } from "../../../ui/Popover";
import { useAgentStore } from "../../agents";
import styles from "./UnsentMention.module.css";

/**
 * A team agent's @Name in an agent's message that no work record backs, so the name called nobody
 * (rule_5a63f674): the same pill as a backed mention in the failed color, at Mira's measured tint.
 * Pressing it, or resting on it a moment, opens a small popover that says the name was not sent
 * and why, which describes the name to assistive technology; Escape, a press outside, leaving
 * it, or scrolling closes it, and focus goes back to the name.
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
  const why = useId();
  const [open, setOpen] = useState(false);
  const popover = usePopover(open);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    if (resting.current !== null) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(() => settle, []);
  const show = () => {
    settle();
    if (pill.current === null) return;
    popover.hang(pill.current);
    setOpen(true);
  };
  const hide = () => {
    settle();
    setOpen(false);
  };
  const later = (then: () => void) => {
    settle();
    resting.current = setTimeout(then, motion.waitMs);
  };
  return (
    <>
      <span
        ref={pill}
        role="button"
        tabIndex={0}
        className={styles.unsent}
        aria-expanded={open}
        aria-label={intl.formatMessage({ id: "conversation.mention.notSentLabel" }, { to })}
        aria-describedby={open ? why : undefined}
        onClick={() => (open ? hide() : show())}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (open) hide();
          else show();
        }}
        onPointerEnter={() => (open ? settle() : later(show))}
        onPointerLeave={() => (open ? later(hide) : settle())}
      >
        {props.name}
      </span>
      <Popover
        popover={popover}
        opener={pill}
        onDismiss={() => {
          hide();
          pill.current?.focus();
        }}
        // The popover hangs where the name was; once the conversation scrolls, it is elsewhere.
        onScrollAway={hide}
        id={why}
        role="tooltip"
        className={styles.popover}
        onPointerEnter={settle}
        onPointerLeave={() => later(hide)}
      >
        <p className={styles.caption}>
          <FormattedMessage id="conversation.mention.notSent" />
        </p>
        <p className={styles.why}>
          <FormattedMessage id="conversation.mention.notSentWhy" values={{ from, to }} />
        </p>
      </Popover>
    </>
  );
}
