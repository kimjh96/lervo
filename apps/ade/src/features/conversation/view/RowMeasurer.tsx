import type { ConversationItem } from "@lervo/session-host-contract";
import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import styles from "./Conversation.module.css";
import { rowHeight } from "./row-height";

/**
 * Renders `items` as rows out of sight, at the list's width, and reports each row's height. A
 * list that opens measures before its first paint, so it shows once, settled; a page that lands
 * above placed rows measures after the frame, a few rows a frame.
 */
export function RowMeasurer(props: {
  items: readonly ConversationItem[];
  /** Whether to measure before the frame paints. */
  beforePaint: boolean;
  onMeasured: (heights: ReadonlyMap<string, number>) => void;
  /** A row as the list renders it, with the ref that measures it. */
  row: (item: ConversationItem, measure: (node: HTMLElement | null) => void) => ReactNode;
}) {
  const { items, beforePaint } = props;
  // The rows' nodes by item, as their refs keep them while they are mounted.
  const [nodes] = useState(() => new Map<string, HTMLElement>());
  const read = useEffectEvent(() => {
    if (items.length === 0) return;
    const heights = new Map<string, number>();
    for (const item of items) {
      // The virtualizer measures a row it mounts by the same height.
      const node = nodes.get(item.itemId);
      if (node !== undefined) heights.set(item.itemId, rowHeight(node));
    }
    props.onMeasured(heights);
  });
  useLayoutEffect(() => {
    if (beforePaint) read();
  }, [items, beforePaint]);
  useEffect(() => {
    if (!beforePaint) read();
  }, [items, beforePaint]);
  if (items.length === 0) return null;
  return (
    <div className={styles.measurer} aria-hidden="true" inert>
      <div className={styles.rows}>
        {items.map((item) => (
          <MeasuredRow key={item.itemId} item={item} nodes={nodes} row={props.row} />
        ))}
      </div>
    </div>
  );
}

/** One row out of sight, kept by its item's ID while it is mounted. */
function MeasuredRow(props: {
  item: ConversationItem;
  nodes: Map<string, HTMLElement>;
  row: (item: ConversationItem, measure: (node: HTMLElement | null) => void) => ReactNode;
}) {
  const { item, nodes } = props;
  return props.row(item, (node) => {
    if (node === null) nodes.delete(item.itemId);
    else nodes.set(item.itemId, node);
  });
}
