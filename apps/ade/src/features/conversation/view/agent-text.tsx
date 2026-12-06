// An agent's text as the conversation renders it: Markdown, from a chunk that loads on its own.
import { lazy, Suspense } from "react";

import type { InlineMark } from "./markdown";
import styles from "./renderers.module.css";

// The Markdown renderers load as their own chunk as soon as the interface starts, so the start
// screen's JavaScript stays within its budget and a conversation rarely waits for them.
let markdown: typeof import("./markdown") | null = null;
const loading = import("./markdown").then((module) => (markdown = module));
const Markdown = lazy(() => loading.then((module) => ({ default: module.Markdown })));
const InlineMarkdown = lazy(() => loading.then((module) => ({ default: module.InlineMarkdown })));

/** Text split at blank lines, one paragraph each, while the Markdown renderer loads. */
function Paragraphs(props: { text: string; className: string | undefined }) {
  const paragraphs = props.text.split(/\n{2,}/u);
  return (
    <div className={props.className}>
      {paragraphs.map((paragraph, index) => (
        // Paragraphs have no identity beyond their order within one immutable message.
        <p key={index}>{paragraph}</p>
      ))}
    </div>
  );
}

/**
 * An agent's text as Markdown, as plain paragraphs until the renderer has loaded. `live` says the
 * text still streams.
 */
export function AgentText(props: { text: string; className: string | undefined; live?: boolean }) {
  // A loaded chunk renders at once. React.lazy suspends on its first render even then, so the
  // first message painted as plain paragraphs and then moved into its Markdown (ADE motion, rule
  // 5; audit 13).
  if (markdown !== null)
    return (
      <div className={props.className}>
        <markdown.Markdown text={props.text} live={props.live} />
      </div>
    );
  return (
    <div className={props.className}>
      <Suspense fallback={<Paragraphs text={props.text} className={undefined} />}>
        <Markdown text={props.text} live={props.live} />
      </Suspense>
    </div>
  );
}

/** One line of an agent's text with the marks its place shows, as written until the renderer loads. */
export function AgentLine(props: { text: string; marks: readonly InlineMark[] }) {
  // A loaded chunk renders at once. React.lazy suspends on its first render even then, which
  // would show the line's symbols for a moment.
  if (markdown !== null) return <markdown.InlineMarkdown text={props.text} marks={props.marks} />;
  return (
    <Suspense fallback={props.text}>
      <InlineMarkdown text={props.text} marks={props.marks} />
    </Suspense>
  );
}

/** A question's text in the card above the reply card, as the agent's message renders it. */
export function QuestionText(props: { text: string }) {
  return <AgentText text={props.text} className={styles.agent} />;
}
