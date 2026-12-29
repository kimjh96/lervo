import type { ConversationItem } from "@lervo/session-host-contract";

import { BackedMention } from "../BackedMention/BackedMention";
import { MentionJudgmentProvider } from "../mention-judgment";
import { NoticesOver } from "../notices-over-context";
import { ConversationItemView } from "../ConversationItemView/ConversationItemView";
import { SpeakerPlace } from "../SpeakerPlace/SpeakerPlace";
import type { RowTimeline } from "../timeline";
import { UnsentMention } from "../UnsentMention/UnsentMention";

/**
 * A row's speaker line, when the speaker changes there, and its item, with the notices it waits
 * on and the core's judgment of its mentions.
 */
export function RowItem(props: {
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
