import { MetaWords, SweepingWords } from "@lervo/ui";
import type { SentencePart } from "../../model/line-content";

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
    <MetaWords tone={props.kind === "needs" ? "attention" : "quiet"}>{props.children}</MetaWords>
  );
}
