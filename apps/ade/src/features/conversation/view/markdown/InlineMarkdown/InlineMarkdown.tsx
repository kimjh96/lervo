import { useMemo } from "react";

import { inline, type InlineMark } from "../inline";
import { lexInline } from "../lexer";

/**
 * One line of an agent's text, such as a choice's label, with the inline Markdown its place
 * shows. It reads no blocks, so a leading `#` or `-` stays text, and a mark the place leaves out
 * shows its text without the symbols.
 */
export default function InlineMarkdown(props: { text: string; marks: readonly InlineMark[] }) {
  const tokens = useMemo(() => lexInline(props.text), [props.text]);
  const marks = useMemo(() => new Set(props.marks), [props.marks]);
  return inline(tokens, marks);
}
