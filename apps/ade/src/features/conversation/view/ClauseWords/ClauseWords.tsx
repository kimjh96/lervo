import { type ReactNode } from "react";
import { SweepingWords, Text } from "@lervo/ui";
import type { SentencePart } from "../../model/line-content";

/** One clause's words as its kind reads: work sweeps, the owner's turn is amber, the rest quiet. */
export function ClauseWords(props: { kind: SentencePart["kind"]; children: ReactNode }) {
  return props.kind === "work" || props.kind === "retry" ? (
    <SweepingWords>{props.children}</SweepingWords>
  ) : (
    <Text tone={props.kind === "needs" ? "attention" : "tertiary"}>{props.children}</Text>
  );
}
