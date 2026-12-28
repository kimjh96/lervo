import { useViewChunk } from "../../../../chunks";
import type { InlineMark } from "../markdown";
import { markdownChunk } from "../parts";

/**
 * One line of an agent's text with the marks its place shows, as written until the renderer loads
 * or when it could not.
 */
export function AgentLine(props: { text: string; marks: readonly InlineMark[] }) {
  const state = useViewChunk(markdownChunk, false);
  if (state.kind !== "loaded") return props.text;
  const { InlineMarkdown } = state.view;
  return <InlineMarkdown text={props.text} marks={props.marks} />;
}
