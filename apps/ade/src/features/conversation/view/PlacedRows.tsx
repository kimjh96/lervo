import type { ConversationItem } from "@lervo/session-host-contract";
import type { Virtualizer } from "@tanstack/react-virtual";
import { Fragment, type ReactNode, type Ref } from "react";

import type { listPaces } from "../model/pacing";
import styles from "./Conversation.module.css";
import { ListPaces } from "./paced";

/**
 * One row as the list places it (`index` in the virtual list) or as it is measured out of sight
 * (no index), at `at` among the items shown.
 */
export type Row = (
  item: ConversationItem,
  at: number,
  index: number | undefined,
  measure: (node: HTMLDivElement | null) => void,
) => ReactNode;

/**
 * A box as tall as the placed rows, with the mounted rows lowered to where the first of them
 * starts; the room above them stands for the rows not mounted. The rows lie in reading order, so
 * the eye, assistive technology, and the focus meet them in one order.
 */
export function PlacedRows({
  ref,
  ...props
}: {
  ref: Ref<HTMLDivElement>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  shown: readonly ConversationItem[];
  /** The index among `shown` of the first row the list places. */
  from: number;
  paces: ReturnType<typeof listPaces>;
  row: Row;
}) {
  const { virtualizer, shown, from } = props;
  const rows = virtualizer.getVirtualItems();
  const margin = virtualizer.options.scrollMargin;
  return (
    <div ref={ref} className={styles.rowsBox} style={{ blockSize: virtualizer.getTotalSize() }}>
      <div
        className={styles.rows}
        style={{ paddingBlockStart: (rows[0]?.start ?? margin) - margin }}
      >
        <ListPaces value={props.paces}>
          {rows.map((placedRow) => {
            const at = from + placedRow.index;
            const item = shown[at];
            if (item === undefined) return null;
            return (
              <Fragment key={placedRow.key}>
                {props.row(item, at, placedRow.index, virtualizer.measureElement)}
              </Fragment>
            );
          })}
        </ListPaces>
      </div>
    </div>
  );
}
