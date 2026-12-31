import type { ConversationItem } from "@lervo/session-host-contract";
import { memo } from "react";
import { shallow } from "zustand/shallow";

import { BackedMention } from "../BackedMention";
import { LateMentionsProvider, useLateMentions } from "../late-mentions";
import { HeldWordProvider } from "../held-words-context";
import { MentionJudgmentProvider } from "../mention-judgment";
import { NoticeOver } from "../notices-over-context";
import { RowQuestionProvider } from "../questions-context";
import { ConversationItemView } from "../ConversationItemView";
import { type RowReads, sameReads } from "../row-reads";
import { SpeakerPlace } from "../SpeakerPlace";
import { UnsentMention } from "../UnsentMention";

interface RowItemProps {
  /** The row's name in the list, which stays its own while its item is replaced. */
  row: string;
  item: ConversationItem;
  reads: RowReads;
  history: number;
  /** Whether a speaker line it takes now opens its space. */
  lineOpens: boolean;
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
export const RowItem = memo(function RowItem(props: RowItemProps) {
  const { item } = props;
  const isLate = useLateMentions(props.row);
  const { speaks, agentId, judgment, over, held, question } = props.reads;
  return (
    <>
      <SpeakerPlace
        item={item}
        history={props.history}
        speaks={speaks}
        opens={props.lineOpens}
        agentId={agentId}
      />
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
              <LateMentionsProvider value={isLate}>
                <ConversationItemView item={item} />
              </LateMentionsProvider>
            </RowQuestionProvider>
          </HeldWordProvider>
        </MentionJudgmentProvider>
      </NoticeOver>
    </>
  );
}, sameItem);
