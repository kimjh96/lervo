import { SweepingWords, Text } from "@lervo/ui";
import type { SentencePart } from "../../model/line-content";

/** The color of a clause's words at rest, which an ellipsis that cuts them takes too. */
export const toneOf = (kind: SentencePart["kind"]) => (kind === "needs" ? "attention" : "tertiary");

/**
 * One clause's words as its kind reads: work sweeps, the owner's turn is amber, the rest quiet. Words
 * laid out to be measured, or that the line's ellipsis cuts, stand `still`.
 */
export function ClauseWords(props: {
  kind: SentencePart["kind"];
  still?: boolean | undefined;
  children: string;
}) {
  return props.kind === "work" || props.kind === "retry" ? (
    <SweepingWords still={props.still}>{props.children}</SweepingWords>
  ) : (
    <Text tone={toneOf(props.kind)}>{props.children}</Text>
  );
}
