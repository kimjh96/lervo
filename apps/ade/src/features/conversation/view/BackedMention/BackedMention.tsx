import { useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { motion } from "@lervo/design-tokens";
import { Mention, Popover, usePopover } from "@lervo/ui";
import { failureCode } from "../../../../ports";
import { type BackedName, type BackedWork, type BackedWorkReader } from "../../model/backed-work";
import { OpeningReads, type ReadStart } from "../../model/opening-reads";
import styles from "./BackedMention.module.css";
import { WorkCard } from "../WorkCard";

type Read = { readonly work: BackedWork } | { readonly failed: string } | null;

/**
 * A team agent's @Name in an agent's message that a work record backs (Mira's mockup,
 * pli_9c40afe0): today's mention pill, pressable. Pressing it, or resting on it a moment, reads
 * the work through the core and then opens a popover with what the message gave and how the work
 * stands now, so nothing in it arrives after it opened. Escape, a press outside, leaving it, or
 * scrolling closes it, and focus goes back to the name.
 */
export function BackedMention(props: {
  name: string;
  backed: BackedName;
  read: BackedWorkReader;
  quiet: boolean;
}) {
  const intl = useIntl();
  const pill = useRef<HTMLSpanElement>(null);
  const described = useId();
  const [open, setOpen] = useState(false);
  const popover = usePopover(open);
  const [read, setRead] = useState<Read>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Which read may open the popover: the newest, unless the pointer's rest started it and left.
  const reads = useRef(new OpeningReads());
  const settle = () => {
    if (resting.current !== null) clearTimeout(resting.current);
    resting.current = null;
  };
  useEffect(() => settle, []);
  const show = (by: ReadStart) => {
    settle();
    const read = reads.current.start(by);
    // The work is read again at each opening, since it moves on after the message.
    void props.read(props.backed).then(
      (work) =>
        reads.current.opens(read) &&
        reveal(work === null ? { failed: "work_not_found" } : { work }),
      (failure: unknown) => reads.current.opens(read) && reveal({ failed: failureCode(failure) }),
    );
  };
  const reveal = (next: Read) => {
    if (pill.current === null) return;
    setRead(next);
    popover.hang(pill.current);
    setOpen(true);
  };
  const hide = () => {
    settle();
    reads.current.closed();
    setOpen(false);
  };
  /** The pointer left the name before the popover opened: what its rest started opens nothing. */
  const passed = () => {
    settle();
    reads.current.left();
  };
  const later = (then: () => void) => {
    settle();
    resting.current = setTimeout(then, motion.waitMs);
  };
  const work = read !== null && "work" in read ? read.work : null;
  return (
    <>
      <Mention
        ref={pill}
        tone="backed"
        quiet={props.quiet}
        expanded={open}
        label={
          work === null
            ? undefined
            : intl.formatMessage(
                { id: "conversation.mention.backedLabel" },
                {
                  to: props.name.replace(/^@/u, ""),
                  kind: work.kind,
                  title: work.title,
                },
              )
        }
        describedBy={open ? described : undefined}
        onPress={() => (open ? hide() : show("press"))}
        onPointerEnter={() => (open ? settle() : later(() => show("rest")))}
        onPointerLeave={() => (open ? later(hide) : passed())}
      >
        {props.name}
      </Mention>
      <Popover
        popover={popover}
        opener={pill}
        onDismiss={() => {
          hide();
          pill.current?.focus();
        }}
        onAway={hide}
        id={described}
        role="tooltip"
        className={read !== null && "work" in read ? styles.popover : styles.small}
        onPointerEnter={settle}
        onPointerLeave={() => later(hide)}
      >
        {/* motion: Fixed parts */}
        {read === null ? null : "work" in read ? (
          <WorkCard work={read.work} />
        ) : (
          <p className={styles.caption}>
            <FormattedMessage id="conversation.work.unreadable" values={{ code: read.failed }} />
          </p>
        )}
      </Popover>
    </>
  );
}
