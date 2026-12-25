import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import styles from "./HeldMessage.module.css";
import { OpeningLine } from "./OpeningLine";
import { useToolLine } from "./ToolLinesProvider";

/**
 * A message an agent sent after an answer a hook held (ADR-0981). The first of them carries the
 * line that says how many there are; pressing it opens each in its own place, among the tool lines
 * the agent ran between them, and again closes them (ADE motion, "Disclosure").
 */
export function HeldMessage(props: {
  /** Whether the line stands in this message's row. */
  first: boolean;
  line: string;
  count: number;
  children: ReactNode;
}) {
  const { first, line, count } = props;
  const [opened, toggle] = useToolLine(line);
  return (
    <div className={styles.held}>
      {/* motion: Fixed parts */}
      {first ? (
        <OpeningLine opens opened={opened} toggle={toggle}>
          {/* The count changes in place as another message joins the line. */}
          <Presence as="span" enterOnMount={false} contentKey={String(count)}>
            <span>
              <FormattedMessage id="conversation.afterAnswer" values={{ count }} />
            </span>
          </Presence>
        </OpeningLine>
      ) : null}
      <Presence dwell={false} enterOnMount={false}>
        {opened ? <div className={first ? styles.first : styles.next}>{props.children}</div> : null}
      </Presence>
    </div>
  );
}
