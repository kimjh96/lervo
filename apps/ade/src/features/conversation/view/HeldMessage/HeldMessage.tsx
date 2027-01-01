import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { Disclosure, DisclosureCaret, LineButton, Presence } from "@lervo/ui";

import styles from "./HeldMessage.module.css";
import { useToolLine } from "../ToolLinesProvider";

/**
 * A message an agent sent after an answer a hook held (ADR-0985). The first of them carries the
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
    <div>
      <Disclosure
        open={opened}
        line={
          /* motion: Fixed parts */
          first ? (
            <div className={styles.line}>
              <LineButton room="hover" width="content" expanded={opened} onClick={toggle}>
                <span className={styles.caret}>
                  <DisclosureCaret />
                </span>
                {/* The count changes in place as another message joins the line. */}
                <Presence as="span" enterOnMount={false} contentKey={String(count)}>
                  <span>
                    <FormattedMessage id="conversation.afterAnswer" values={{ count }} />
                  </span>
                </Presence>
              </LineButton>
            </div>
          ) : null
        }
      >
        <div className={first ? styles.first : styles.next} data-row-room>
          {props.children}
        </div>
      </Disclosure>
    </div>
  );
}
