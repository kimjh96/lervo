// ADR-0898: where the knowledge store keeps the deliveries of one turn. A prompt keeps it in the
// turn's open marker, so every way the turn can end records the same link, also where the hook or
// worker that records it holds the session only as another digest.
import { turnKnowledgeLinkEventSchemaVersion } from "@lervo/event-contract";
import { sha256 } from "@lervo/repository-knowledge";

import type { OpenTerminalTurn } from "./terminal-open-turns.js";

const HASH = /^sha256:[a-f0-9]{64}$/u;

export interface TurnKnowledgeLink {
  /** The digest the knowledge store keeps for the session, not the turn's `providerSessionDigest`. */
  sessionDigest: string;
  /** The store's newest sequence at the turn's own prompt; null when that prompt recorded none. */
  startSeq: number | null;
}

export function isTurnKnowledgeLink(value: unknown): value is TurnKnowledgeLink {
  if (value === null || typeof value !== "object") return false;
  const { sessionDigest, startSeq } = value as Partial<TurnKnowledgeLink>;
  return (
    typeof sessionDigest === "string" &&
    HASH.test(sessionDigest) &&
    (startSeq === null || (Number.isSafeInteger(startSeq) && startSeq! >= 0))
  );
}

/** What a prompt keeps in its turn's open marker, for whichever ending records the turn. */
export function promptKnowledgeMark(
  seqAtPrompt: OpenTerminalTurn["knowledgeSeqAtPrompt"],
  providerSessionId: string | undefined,
): Pick<OpenTerminalTurn, "knowledgeSeqAtPrompt" | "knowledgeSessionDigest"> {
  return {
    ...(seqAtPrompt === undefined ? {} : { knowledgeSeqAtPrompt: seqAtPrompt }),
    ...(providerSessionId === undefined
      ? {}
      : { knowledgeSessionDigest: sha256(providerSessionId) }),
  };
}

/** The link the turn's own marker holds, or null for a marker from before it kept the session. */
export function markedTurnKnowledgeLink(marker: OpenTerminalTurn): TurnKnowledgeLink | null {
  return marker.knowledgeSessionDigest === undefined
    ? null
    : {
        sessionDigest: marker.knowledgeSessionDigest,
        startSeq: marker.knowledgeSeqAtPrompt ?? null,
      };
}

/** `link`, or null below the writer version whose turn record admits it. */
export function writableTurnKnowledgeLink(
  link: TurnKnowledgeLink | null,
  writer: number,
): TurnKnowledgeLink | null {
  return writer < turnKnowledgeLinkEventSchemaVersion ? null : link;
}
