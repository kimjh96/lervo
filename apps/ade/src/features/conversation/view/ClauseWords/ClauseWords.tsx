import { SweepingWords, Text } from "@lervo/ui";
import type { SentencePart } from "../../model/line-content";

/**
 * One clause's words as its kind reads: work sweeps, the owner's turn is amber, the rest quiet. In
 * a sentence `cut` short, work stands still.
 */
export function ClauseWords(props: {
  kind: SentencePart["kind"];
  cut?: boolean;
  children: string;
}) {
  return props.kind === "work" || props.kind === "retry" ? (
    <SweepingWords still={props.cut === true}>{props.children}</SweepingWords>
  ) : (
    <Text tone={props.kind === "needs" ? "attention" : "tertiary"}>{props.children}</Text>
  );
}
