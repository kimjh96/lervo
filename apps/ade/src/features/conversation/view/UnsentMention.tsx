import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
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
  const popover = useRef<HTMLDivElement>(null);
  const why = useId();
  const [open, setOpen] = useState(false);
  // Where the popover hangs. It stays after closing, so the popover fades out where it was; the
  // portal comes with the first opening, so a pill that never opens leaves nothing in the body.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = () => {
    if (resting.current !== null) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(() => settle, []);
  const show = () => {
    settle();
    const box = pill.current?.getBoundingClientRect();
    if (box === undefined) return;
    setAt({ top: box.bottom + GAP, left: box.left });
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
  useDismiss([pill, popover], open, () => {
    hide();
    pill.current?.focus();
  });
  // The popover hangs where the name was; once the conversation scrolls, the name is elsewhere.
  useEffect(() => {
    if (!open) return;
    const onScroll = () => setOpen(false);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [open]);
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
      {/* motion: Overlays: command palette, menus, popovers */}
      {at === null
        ? null
        : createPortal(
            <div className={styles.place} style={{ top: at.top, left: at.left } as CSSProperties}>
              <Presence arrival="rise">
                {open ? (
                  <div
                    ref={popover}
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
                      <FormattedMessage
                        id="conversation.mention.notSentWhy"
                        values={{ from, to }}
                      />
                    </p>
                  </div>
                ) : null}
              </Presence>
            </div>,
            document.body,
          )}
    </>
  );
}
