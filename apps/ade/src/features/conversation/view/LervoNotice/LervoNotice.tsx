import type { ConversationItem } from "@lervo/session-host-contract";
import { Presence } from "@lervo/ui";

import styles from "../message-lines.module.css";
import { goesWhenOver } from "../../model/notices-over";
import { showsNothing } from "../../model/shown-items";
import { useNoticeOver } from "../notices-over-context";
import { LervoNoticeLine } from "../LervoNoticeLine/LervoNoticeLine";

export function LervoNotice({
  item,
}: {
  item: Extract<ConversationItem, { kind: "lervo_notice" }>;
}) {
  const over = useNoticeOver(item.itemId);
  if (showsNothing(item)) return null;
  if (!goesWhenOver(item)) return <LervoNoticeLine item={item} />;
  // A line that is over gives its space back; one that was over before it showed never had any.
  return (
    <Presence enterOnMount={false}>
      {over ? null : (
        <div className={styles.ending}>
          <LervoNoticeLine item={item} />
        </div>
      )}
    </Presence>
  );
}
