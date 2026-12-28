import type { ConversationItem } from "@lervo/session-host-contract";
import { memo, type ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { shallow } from "zustand/shallow";
import { Presence } from "@lervo/ui";

import { ArrivingRow } from "../ArrivingRow/ArrivingRow";
import { BackedMention } from "../BackedMention/BackedMention";
import styles from "../Conversation/Conversation.module.css";
import { HeldWordProvider } from "../held-words-context";
import { MentionJudgmentProvider } from "../mention-judgment";
import { NoticeOver } from "../notices-over-context";
import { RowQuestionProvider } from "../questions-context";
import { ConversationItemView } from "../ConversationItemView/ConversationItemView";
import type { RowMarks } from "../conversation-list";
import type { RowLies } from "../conversation-list";
import { type RowReads, sameReads } from "../row-reads";
import { SpeakerPlace } from "../SpeakerPlace/SpeakerPlace";
import { UnsentMention } from "../UnsentMention/UnsentMention";

interface RowItemProps {
  item: ConversationItem;
  reads: RowReads;
  history: string;
}

/** Whether what a row holds is given the same as before. What it reads is compared by value. */
function sameItem(before: RowItemProps, after: RowItemProps): boolean {
  const { reads: read, ...was } = before;
  const { reads, ...now } = after;
  return shallow(was, now) && sameReads(read, reads);
}

/**
 * A row's speaker line, when the speaker changes there, and its item with what it reads. It stands
 * apart from the row's index: a full window drops its oldest item for each that arrives, which
 * moves the index of every row and changes nothing that a row holds.
 */
const RowItem = memo(function RowItem(props: RowItemProps) {
  const { item } = props;
  const { speaks, agentId, judgment, over, held, question } = props.reads;
  return (
    <>
      <SpeakerPlace item={item} history={props.history} speaks={speaks} agentId={agentId} />
      <NoticeOver value={over}>
        <MentionJudgmentProvider
          value={
            judgment === undefined
              ? null
              : { judgment, Unsent: UnsentMention, Backed: BackedMention }
          }
        >
          <HeldWordProvider value={held}>
            <RowQuestionProvider value={question}>
              <ConversationItemView item={item} />
            </RowQuestionProvider>
          </HeldWordProvider>
        </MentionJudgmentProvider>
      </NoticeOver>
    </>
  );
}, sameItem);

interface RowProps {
  item: ConversationItem;
  /** The row's index in the virtual list. */
  at: number;
  lies: RowLies;
  /** How far a row that lies apart stands from where the flow of those in view starts. */
  fromFlow: number | undefined;
  measure: (node: HTMLDivElement | null) => void;
  marks: RowMarks | undefined;
  arrived: boolean;
  /** Whether the view stands at the live end, which it keeps as an arriving row opens. */
  live: boolean;
  reads: RowReads;
  history: string;
  queued: boolean;
  leads: boolean;
  lead: ReactNode;
}

/** Whether a row is given the same as before. Its marks and what it reads are compared by value. */
function sameRow(before: RowProps, after: RowProps): boolean {
  const { marks: marked, reads: read, ...was } = before;
  const { marks, reads, ...now } = after;
  return shallow(was, now) && shallow(marked, marks) && sameReads(read, reads);
}

/**
 * One row of the conversation: its item, the mark of a reply that waits, and the Lervo notice under
 * the first message.
 *
 * It is drawn again only when something it is given changes. Each step of a scroll renders the list,
 * and drew every mounted row again in the frame that mounts the next ones (pli_4077827d). Each item
 * that arrived did too, since the timeline and the marks are worked out again for it, and the web
 * view kept what those renders left behind (pli_a13603ae).
 */
export const ConversationRow = memo(function ConversationRow(props: RowProps) {
  return (
    <ArrivingRow
      measure={props.measure}
      data-index={props.at}
      {...props.marks}
      className={styles.row}
      data-aside={props.lies === "aside" || undefined}
      data-apart={props.lies === "apart" || undefined}
      style={props.lies === "apart" ? { insetBlockStart: props.fromFlow } : undefined}
      arrived={props.arrived}
      opens={props.live && props.lies === "flow"}
    >
      <RowItem item={props.item} reads={props.reads} history={props.history} />
      <Presence className={styles.queued} enterOnMount={false}>
        {props.queued ? <FormattedMessage id="conversation.queued" /> : null}
      </Presence>
      {/* motion: Lervo notices in the conversation */}
      {props.leads ? (
        <Presence className={styles.lead} enterOnMount={false}>
          {props.lead ?? null}
        </Presence>
      ) : null}
    </ArrivingRow>
  );
}, sameRow);
