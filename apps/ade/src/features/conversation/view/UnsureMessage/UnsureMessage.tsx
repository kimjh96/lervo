import { useCallback, useRef, useState } from "react";
import { FormattedMessage } from "react-intl";

import { Notice } from "../Notice";
import { unsureSentence } from "../notice-sentences";
import { useToolLine } from "../ToolLinesProvider";
import styles from "../notice-details.module.css";
import { useWholeMessage, WholeMessage } from "../WholeMessage";
import { useWholeMessages } from "../WholeMessages";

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
 * and the whole message can be read, opening shows it: opened before the words are here, the caret
 * turns at once and the text unfolds when they come. Without that, the start shows as the core cut
 * it, and nothing more is cut. A text that fits its two lines has no caret, since its words would
 * only repeat. Lervo never sends the message again by itself.
 */
export function UnsureMessage(props: { line: string; text: string; message: string | undefined }) {
  const source = useWholeMessages();
  // The core cuts a long message and ends it with "…"; a whole one has nothing more to read.
  const cut = props.text.trimEnd().endsWith("…");
  const message = cut ? props.message : undefined;
  const readable = source.read !== undefined && message !== undefined;
  const [opened, toggle] = useToolLine(props.line);
  const whole = useWholeMessage(source, message, opened);
  const [overflows, folded] = useOverflows<HTMLParagraphElement>();
  // Words already read stay, also while a lost connection leaves nothing to read them with.
  const reads = readable || whole.words !== null;
  const opens = reads || overflows;
  const start = (
    <p
      ref={folded}
      className={`${styles.detail} ${styles.folded}`}
      data-folded={opened && !whole.waits ? undefined : ""}
    >
      {props.text}
    </p>
  );
  return (
    <Notice
      folds
      severity={unsureSentence.severity}
      opens={opens ? { opened, toggle } : undefined}
      details={
        // motion: Fixed parts
        reads ? <WholeMessage whole={whole} start={start} /> : start
      }
    >
      <FormattedMessage {...unsureSentence.message} />
    </Notice>
  );
}
