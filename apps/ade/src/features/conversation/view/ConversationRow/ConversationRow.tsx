import type { ConversationItem } from "@lervo/session-host-contract";
import { memo, type ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import { ArrivingRow } from "../ArrivingRow";
import styles from "./ConversationRow.module.css";
import type { RowMarks } from "../conversation-list";
import type { RowLies } from "../conversation-list";
import { RowItem } from "../RowItem";
import { type RowReads, sameReads } from "../row-reads";
import { sameFields } from "../same-fields";

interface RowProps {
  item: ConversationItem;
  /** The row's name in the list, and its index there. */
  row: string;
  at: number;
  lies: RowLies;
  /** How far a row that lies apart stands from where the flow of those in view starts. */
  fromFlow: number | undefined;
  measure: (node: HTMLDivElement | null, arrived: boolean) => void;
  marks: RowMarks | undefined;
  arrived: boolean;
  /** Whether the row, which arrived, opens its space as it mounts. */
  opens: boolean;
  /** Whether a speaker line it takes now opens its space (`SpeakerPlace`). */
  lineOpens: boolean;
  reads: RowReads;
  history: number;
  queued: boolean;
  leads: boolean;
  lead: ReactNode;
}

const COMPARED_BY_VALUE = ["marks", "reads"] as const;

/** Whether a row is given the same as before. Its marks and what it reads are compared by value. */
function sameRow(before: RowProps, after: RowProps): boolean {
  return (
    sameFields(before, after, COMPARED_BY_VALUE) &&
    sameFields(before.marks, after.marks) &&
    sameReads(before.reads, after.reads)
  );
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
      opens={props.opens}
    >
      <RowItem
        row={props.row}
        item={props.item}
        reads={props.reads}
        history={props.history}
        lineOpens={props.lineOpens}
      />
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
