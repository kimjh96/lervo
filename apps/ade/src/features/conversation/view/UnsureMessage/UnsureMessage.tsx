import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { FormattedMessage } from "react-intl";
import { LineButton, Presence, useResizeSpace } from "@lervo/ui";

import { Notice } from "../Notice/Notice";
import { unsureSentence } from "../notice-sentences";
import { useToolLine } from "../ToolLinesProvider/ToolLinesProvider";
import { type ReadMessage, useReadMessage } from "../whole-messages";
import styles from "../notice-details.module.css";

/** The height of a folded text: two lines of `type.meta`, as `.folded[data-folded]` caps it. */
export function foldedHeight(style: Pick<CSSStyleDeclaration, "getPropertyValue">): number {
  const size = Number.parseFloat(style.getPropertyValue("--type-meta-size"));
  const lineHeight = Number.parseFloat(style.getPropertyValue("--type-meta-line-height"));
  return 2 * size * lineHeight;
}

/**
 * Whether the element's text runs past two folded lines. It measures its text against the folded
 * height, not against what the element shows, so an opened text, which shows all of it, still
 * overflows and keeps its caret to fold it again; the room the element keeps below its text is
 * not text. Returns the answer and the ref for the element.
 */
function useOverflows<T extends HTMLElement>(): [boolean, (element: T | null) => void] {
  const [overflows, setOverflows] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  const ref = useCallback((element: T | null) => {
    stop.current?.();
    stop.current = null;
    if (element === null) return;
    // The field's padding is not text, so it does not count toward the folded lines.
    const measure = () => {
      const style = getComputedStyle(element);
      const room = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      setOverflows(element.scrollHeight - room > foldedHeight(style) + 1);
    };
    // Measured as the element joins, in the commit that adds it, so the caret arrives with the
    // first paint (ADE motion, rule 5); the observer's first report comes only after that paint.
    measure();
    if (typeof ResizeObserver !== "function") return;
    // The observer reports again whenever the width changes the lines.
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    stop.current = () => sizes.disconnect();
  }, []);
  return [overflows, ref];
}

/**
 * A message of the owner's of which nobody can tell whether the agent got it. Text the person wrote
 * is never cut (ADE design system, "Truncation"): closed, the line shows its first two lines, the
 * second fading out at its end, and a caret opens all of it. Where the core gave only the start
 * and the whole message can be read, opening reads it; without that, the start shows as the core
 * cut it, and nothing more is cut. A text that fits its two lines has no caret, since its words
 * would only repeat. Lervo never sends the message again by itself.
 */
export function UnsureMessage(props: { line: string; text: string; message: string | undefined }) {
  const read = useReadMessage();
  // The core cuts a long message and ends it with "…"; a whole one has nothing more to read.
  const cut = props.text.trimEnd().endsWith("…");
  const readable = read !== undefined && props.message !== undefined && cut;
  const [opened, toggle] = useToolLine(props.line);
  const [overflows, folded] = useOverflows<HTMLParagraphElement>();
  const space = useResizeSpace<HTMLDivElement>();
  const opens = readable || overflows;
  const start = (
    <p
      ref={folded}
      className={`${styles.detail} ${styles.folded}`}
      data-folded={opened ? undefined : ""}
    >
      {props.text}
    </p>
  );
  return (
    <Notice
      ref={space}
      severity={unsureSentence.severity}
      opens={opens ? { opened, toggle } : undefined}
      details={
        // motion: Fixed parts
        readable && props.message !== undefined ? (
          <WholeMessage read={read} message={props.message} opened={opened} start={start} />
        ) : (
          start
        )
      }
    >
      <FormattedMessage {...unsureSentence.message} />
    </Notice>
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
      <Presence dwell={false} enterOnMount={false}>
        {shown ? null : props.start}
      </Presence>
      <Presence dwell={false} enterOnMount={false}>
        {shown ? <p className={styles.words}>{whole}</p> : null}
      </Presence>
      <Presence dwell={false} enterOnMount={false}>
        {opened && whole === "failed" ? (
          <div className={styles.retry}>
            <LineButton
              room="hover"
              width="content"
              onClick={() => {
                setWhole(null);
                setTries((count) => count + 1);
              }}
            >
              <FormattedMessage id="notice.work_message_unsure.unread" />
            </LineButton>
          </div>
        ) : null}
      </Presence>
    </>
  );
}
