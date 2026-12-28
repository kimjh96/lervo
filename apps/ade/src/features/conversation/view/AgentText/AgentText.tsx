// An agent's text as the conversation renders it: Markdown, from a chunk that loads on its own.
import { useViewChunk } from "../../../../chunks";
import { markdownChunk } from "../parts";

/** Text split at blank lines, one paragraph each, while the Markdown renderer loads or failed. */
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
 * An agent's text as Markdown, as plain paragraphs until the renderer has loaded, and after it
 * failed to load, which the conversation names where it shows its failures (`usePartFailure`).
 * `live` says the text still streams.
 */
export function AgentText(props: { text: string; className: string | undefined; live?: boolean }) {
  const state = useViewChunk(markdownChunk, false);
  if (state.kind !== "loaded") return <Paragraphs text={props.text} className={props.className} />;
  const { Markdown } = state.view;
  return (
    <div className={props.className}>
      <Markdown text={props.text} live={props.live} />
    </div>
  );
}
