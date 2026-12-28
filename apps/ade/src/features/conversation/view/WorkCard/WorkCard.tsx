import { type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { ArrowRightIcon } from "@lervo/ui";
import { AgentMark, useAgentStore } from "../../../agents";
import { type BackedWork, shortCommit, shortItem } from "../../model/backed-work";
import styles from "./WorkCard.module.css";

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
 * agent gave itself names it once. A null party is the person in the conversation, as the core's
 * `work.read` answers it: it reads as "You", with no mark.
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
