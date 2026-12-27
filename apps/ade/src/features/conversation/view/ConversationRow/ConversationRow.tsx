import type { ConversationItem } from "@lervo/session-host-contract";
import { memo, type ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import { ArrivingRow } from "../ArrivingRow/ArrivingRow";
import { BackedMention } from "../BackedMention/BackedMention";
import styles from "../Conversation/Conversation.module.css";
import { MentionJudgmentProvider } from "../mention-judgment";
import { NoticesOver } from "../notices-over-context";
import { ConversationItemView } from "../ConversationItemView/ConversationItemView";
import type { RowMarks } from "../conversation-list";
import type { RowLies } from "../conversation-list";
import { SpeakerPlace } from "../SpeakerPlace/SpeakerPlace";
import type { RowTimeline } from "../timeline";
import { UnsentMention } from "../UnsentMention/UnsentMention";

/**
 * A row's speaker line, when the speaker changes there, and its item, with the notices it waits
 * on and the core's judgment of its mentions.
 */
function RowItem(props: {
  item: ConversationItem;
  over: ReadonlySet<string>;
  room: RowTimeline;
  history: string;
}) {
  const { item, room } = props;
  const judgment = room.judgments.get(item.itemId);
  return (
    <>
      <SpeakerPlace
        item={item}
        history={props.history}
        speaks={room.changes.has(item.itemId)}
        agentId={room.speakers.get(item.itemId)}
      />
      <NoticesOver value={props.over}>
        <MentionJudgmentProvider
          value={
            judgment === undefined
              ? null
              : { judgment, Unsent: UnsentMention, Backed: BackedMention }
          }
        >
          <ConversationItemView item={item} />
        </MentionJudgmentProvider>
      </NoticesOver>
    </>
  );
}

/**
 * One row of the conversation: its item, the mark of a reply that waits, and the Lervo notice under
 * the first message.
 *
 * It is drawn again only when something it is given changes. Each step of a scroll renders the list,
 * and drew every mounted row again in the frame that mounts the next ones (pli_4077827d).
 */
export const ConversationRow = memo(function ConversationRow(props: {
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
  room: RowTimeline;
  over: ReadonlySet<string>;
  history: string;
  queued: boolean;
  leads: boolean;
  lead: ReactNode;
}) {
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
      <RowItem item={props.item} over={props.over} room={props.room} history={props.history} />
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
});
