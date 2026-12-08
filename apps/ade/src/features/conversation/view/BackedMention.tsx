import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { motion } from "@lervo/design-tokens";
import { ArrowRightIcon, Popover, usePopover } from "@lervo/ui";

import { failureCode } from "../../../ports";
import { AgentMark, useAgentStore } from "../../agents";
import {
  type BackedName,
  type BackedWork,
  type BackedWorkReader,
  shortCommit,
  shortItem,
} from "../model/backed-work";
import { OpeningReads, type ReadStart } from "../model/opening-reads";
import styles from "./BackedMention.module.css";

type Read = { readonly work: BackedWork } | { readonly failed: string } | null;

/** What the message gave, as the popover names it. */
const KINDS: Readonly<Record<BackedWork["kind"], { id: string }>> = {
  new_work: { id: "conversation.work.kind.new_work" },
  review: { id: "conversation.work.kind.review" },
  done: { id: "conversation.work.kind.done" },
  sent_back: { id: "conversation.work.kind.sent_back" },
  approved: { id: "conversation.work.kind.approved" },
  question: { id: "conversation.work.kind.question" },
  answer: { id: "conversation.work.kind.answer" },
  handed: { id: "conversation.work.kind.handed" },
  other: { id: "conversation.work.kind.other" },
};

/** How the work stands now. */
const STATUSES: Readonly<Record<BackedWork["status"], { id: string }>> = {
  open: { id: "conversation.work.status.open" },
  done: { id: "conversation.work.status.done" },
  dropped: { id: "conversation.work.status.dropped" },
  approved: { id: "conversation.work.status.approved" },
  sent_back: { id: "conversation.work.status.sent_back" },
  waits: { id: "conversation.work.status.waits" },
  taken: { id: "conversation.work.status.taken" },
  answered: { id: "conversation.work.status.answered" },
};

/** How a status that names who has the move reads when that is the person in the conversation. */
const STATUSES_FOR_YOU: Readonly<Partial<Record<BackedWork["status"], { id: string }>>> = {
  open: { id: "conversation.work.status.openYou" },
  waits: { id: "conversation.work.status.waitsYou" },
};

/**
 * A team agent's @Name in an agent's message that a work record backs (Mira's mockup,
 * pli_9c40afe0): today's mention pill, pressable. Pressing it, or resting on it a moment, reads
 * the work through the core and then opens a popover with what the message gave and how the work
 * stands now, so nothing in it arrives after it opened. Escape, a press outside, leaving it, or
 * scrolling closes it, and focus goes back to the name. A next step's pill (`NextStepsLine`) shows
 * other words in it: `label` is then its accessible name, and `className` adds its own shape.
 */
export function BackedMention(props: {
  name: string;
  backed: BackedName;
  read: BackedWorkReader;
  label?: string | undefined;
  className?: string | undefined;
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
      <span
        ref={pill}
        role="button"
        tabIndex={0}
        className={
          props.className === undefined ? styles.backed : `${styles.backed} ${props.className}`
        }
        aria-expanded={open}
        aria-label={
          props.label ??
          (work === null
            ? undefined
            : intl.formatMessage(
                { id: "conversation.mention.backedLabel" },
                {
                  to: props.name.replace(/^@/u, ""),
                  kind: work.kind,
                  title: work.title,
                },
              ))
        }
        aria-describedby={open ? described : undefined}
        onClick={() => (open ? hide() : show("press"))}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          if (open) hide();
          else show("press");
        }}
        onPointerEnter={() => (open ? settle() : later(() => show("rest")))}
        onPointerLeave={() => (open ? later(hide) : passed())}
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

/** Words with the commit they name after them, in the mono face; the words alone without one. */
function WithCommit(props: { commit: string | null; children: ReactNode }) {
  if (props.commit === null) return props.children;
  return (
    <FormattedMessage
      id="conversation.work.withCommit"
      values={{
        words: props.children,
        commit: <code className={styles.commit}>{props.commit}</code>,
      }}
    />
  );
}

/**
 * The work as the popover shows it: who gave it to whom, what it was, and how it stands now. Work an
 * agent gave itself names it once. A null party is the person in the conversation, which only a
 * next step a person gave or holds reads (`work.read_people`): it reads as "You", with no mark.
 */
export function WorkCard(props: { work: BackedWork }) {
  const { work } = props;
  const intl = useIntl();
  const agents = useAgentStore((store) => store.agents);
  const agentOf = (agentId: string | null) =>
    agents.find((agent) => agent.agentId === agentId) ?? null;
  const nameOf = (agentId: string | null) =>
    agentId === null
      ? intl.formatMessage({ id: "conversation.work.you" })
      : (agentOf(agentId)?.displayName ??
        intl.formatMessage({ id: "conversation.mention.someAgent" }));
  const party = (agentId: string | null) => {
    const agent = agentOf(agentId);
    return (
      <span className={styles.party}>
        {/* motion: Fixed parts */}
        {agent === null ? null : <AgentMark agent={agent} size="sm" />}
        <span className={styles.partyName}>{nameOf(agentId)}</span>
      </span>
    );
  };
  const commit = shortCommit(work.commit);
  const statusCommit = shortCommit(work.statusCommit);
  return (
    <>
      <p className={styles.route}>
        {party(work.fromAgentId)}
        {/* motion: Fixed parts */}
        {work.fromAgentId === work.toAgentId ? null : (
          <>
            <span className={styles.arrow}>
              <ArrowRightIcon size="sm" />
            </span>
            {party(work.toAgentId)}
          </>
        )}
      </p>
      <p className={styles.kind}>
        <WithCommit commit={commit}>
          <FormattedMessage {...KINDS[work.kind]} />
        </WithCommit>
      </p>
      <p className={styles.title}>{work.title}</p>
      {/* motion: Fixed parts */}
      {work.doneWhen === null ? null : (
        <>
          <p className={styles.label}>
            <FormattedMessage id="conversation.work.doneWhen" />
          </p>
          <p className={styles.when}>{work.doneWhen}</p>
        </>
      )}
      <p className={styles.foot}>
        <span>
          <WithCommit commit={statusCommit}>
            <FormattedMessage
              {...((work.statusAgentId === null ? STATUSES_FOR_YOU[work.status] : undefined) ??
                STATUSES[work.status])}
              values={{ agent: nameOf(work.statusAgentId) }}
            />
          </WithCommit>
        </span>
        <span>{shortItem(work.itemId)}</span>
      </p>
    </>
  );
}
