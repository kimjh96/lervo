import { type ReactNode, useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";

import { ChevronDownIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import { clippedWords } from "../model/clipped-words";
import { useToolLine } from "./ToolLinesProvider";
import { type ReadMessage, useReadMessage } from "./whole-messages";
import styles from "./UnknownNotice.module.css";

/** The characters of the message its closed line shows (Mira, "Words for stops"). */
const CLOSED_CHARACTERS = 160;

/**
 * A message of the owner's of which nobody can tell whether the agent got it: the line shows how it
 * starts. Where the whole message can be read, the line opens to all of it, which the person can
 * select and copy; elsewhere it has no caret, since its words would only repeat. Lervo never sends
 * the message again by itself.
 */
export function UnsureMessage(props: { line: string; text: string; message: string | undefined }) {
  const read = useReadMessage();
  // The core cuts a long message and ends it with "…"; a whole one has nothing more to show.
  const cut = props.text.trimEnd().endsWith("…");
  const opens = read !== undefined && props.message !== undefined && cut;
  const [opened, toggle] = useToolLine(props.line);
  const start = <p className={styles.detail}>{clippedWords(props.text, CLOSED_CHARACTERS)}</p>;
  const sentence = (
    <>
      <span className={styles.source}>
        <FormattedMessage id="app.name" />
      </span>
      <span className={styles.sentence}>
        <FormattedMessage id="notice.work_message_unsure" />
      </span>
    </>
  );
  if (!opens || props.message === undefined)
    return (
      <div className={styles.unknown}>
        <p className={styles.still}>{sentence}</p>
        <p className={`${styles.detail} ${styles.flush}`}>
          {clippedWords(props.text, CLOSED_CHARACTERS)}
        </p>
      </div>
    );
  return (
    <div className={styles.unknown}>
      <button type="button" className={styles.line} aria-expanded={opened} onClick={toggle}>
        <span className={styles.caret} data-open={opened ? "true" : undefined} aria-hidden="true">
          <ChevronDownIcon size="sm" />
        </span>
        {sentence}
      </button>
      <WholeMessage read={read} message={props.message} opened={opened} start={start} />
    </div>
  );
}

/**
 * The beginning until the line opens, then the whole message once it is read. A failed reading
 * keeps the beginning and says so under it; pressing that tries again.
 */
function WholeMessage(props: {
  read: NonNullable<ReadMessage>;
  message: string;
  opened: boolean;
  start: ReactNode;
}) {
  const { read, message, opened } = props;
  const [whole, setWhole] = useState<string | "failed" | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!opened) return;
    let current = true;
    read(message).then(
      (text) => current && setWhole(text),
      () => current && setWhole("failed"),
    );
    return () => {
      current = false;
    };
  }, [read, message, opened, tries]);
  const shown = opened && whole !== null && whole !== "failed";
  return (
    <>
      <Presence enterOnMount={false}>{shown ? null : props.start}</Presence>
      <Presence enterOnMount={false}>
        {shown ? <p className={styles.words}>{whole}</p> : null}
      </Presence>
      <Presence enterOnMount={false}>
        {opened && whole === "failed" ? (
          <button
            type="button"
            className={styles.retry}
            onClick={() => {
              setWhole(null);
              setTries((count) => count + 1);
            }}
          >
            <FormattedMessage id="notice.work_message_unsure.unread" />
          </button>
        ) : null}
      </Presence>
    </>
  );
}
