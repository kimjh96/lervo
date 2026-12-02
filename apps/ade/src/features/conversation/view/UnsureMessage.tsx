import { useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { clippedWords } from "../model/clipped-words";
import { useToolLine } from "./ToolLinesProvider";
import { useReadMessage } from "./whole-messages";
import styles from "./UnknownNotice.module.css";

/** The characters of the message its closed line shows (Mira, "Words for stops"). */
const CLOSED_CHARACTERS = 160;

/**
 * A message of the owner's of which nobody can tell whether the agent got it: the line shows how it
 * starts, and opens to all of it, which the person can select and copy. Lervo never sends it again
 * by itself.
 */
export function UnsureMessage(props: { line: string; text: string; message: string | undefined }) {
  const [opened, toggle] = useToolLine(props.line);
  const whole = useWholeMessage(opened ? props.message : undefined) ?? props.text;
  return (
    <div className={styles.unknown}>
      <button type="button" className={styles.line} aria-expanded={opened} onClick={toggle}>
        <span className={styles.caret} data-open={opened ? "true" : undefined} aria-hidden="true">
          <ChevronDownIcon size="sm" />
        </span>
        <span className={styles.source}>
          <FormattedMessage id="app.name" />
        </span>
        <span>
          <FormattedMessage id="notice.work_message_unsure" />
        </span>
      </button>
      <Presence enterOnMount={false}>
        {opened ? null : (
          <p className={styles.detail}>{clippedWords(props.text, CLOSED_CHARACTERS)}</p>
        )}
      </Presence>
      <Presence enterOnMount={false}>
        {opened ? <p className={styles.words}>{whole}</p> : null}
      </Presence>
    </div>
  );
}

/**
 * The whole of the message `messageId` numbers, read once its line opens. Until it arrives, or
 * where it cannot be read, the line's own words show: they are all an older core sends.
 */
function useWholeMessage(messageId: string | undefined): string | undefined {
  const read = useReadMessage();
  const [whole, setWhole] = useState<{ messageId: string; text: string } | null>(null);
  useEffect(() => {
    if (messageId === undefined || read === undefined || whole?.messageId === messageId) return;
    let current = true;
    read(messageId).then(
      (text) => {
        if (current) setWhole({ messageId, text });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [messageId, read, whole]);
  return whole === null ? undefined : whole.text;
}
