// What one turn's end writes (ADR-0700): the record the turn was for is judged, and the names its
// last words said are written in the same write: the ones no open record backs are kept for the
// sender's next turn, and the backed ones are listed with their records, so a surface shows each as
// the hand-over it goes with (rule_5a63f674). A name calls nobody; this end also clears what the
// sender's last end kept (decided 2026-12-02).
import {
  endWorkTurn,
  ownerStopped,
  sameParty,
  withTurnNames,
  type WorkAgent,
  type WorkLanded,
  type WorkLedger,
  type WorkMove,
  type WorkTurnEnd,
  type WorkTurnEnding,
} from "@lervo/repository-knowledge";

import { mentionedAgents } from "./room-mentions.js";
import type { TeamAgent } from "./workspace-participants.js";

export interface TurnEndInput {
  readonly agent: WorkAgent;
  /** The record the turn was for and what it was shown; null when this process cannot say. */
  readonly turn: Pick<WorkTurnEnd, "itemId" | "shown"> | null;
  readonly ending: WorkTurnEnding;
  readonly changedFiles: boolean;
  /** What the merge commits of the results the turn was shown landed. */
  readonly landed: WorkLanded;
  /** The turn's last words; only the agents they name are kept, never the words. */
  readonly text: string | null;
  readonly team: readonly Pick<TeamAgent, "agentId" | "displayName">[];
  readonly providerSessionDigest: string | null;
}

export function turnEndMove(ledger: WorkLedger, input: TurnEndInput): WorkMove {
  const { agent, turn, ending, text } = input;
  const nothing: WorkMove = { ok: true, itemId: agent.workspaceId, events: [] };
  const judged =
    turn !== null
      ? endWorkTurn(ledger, {
          agent,
          itemId: turn.itemId,
          shown: turn.shown,
          ending,
          changedFiles: input.changedFiles,
          landed: input.landed,
        })
      : ending.kind === "stopped"
        ? ownerStopped(ledger, agent)
        : nothing;
  return withTurnNames(judged, ledger, {
    agent,
    named: text === null ? [] : mentionedAgents(text, input.team),
    itemId: turn?.itemId ?? null,
    providerSessionDigest: input.providerSessionDigest,
  });
}

/** Whether the turn's agent gave the result of the work the turn was for. */
export function gaveResult(ledger: WorkLedger, agent: WorkAgent, itemId: string): boolean {
  const record = ledger.records.get(itemId);
  return (
    record !== undefined &&
    record.result !== null &&
    sameParty(record.worker, agent) &&
    record.revision > (ledger.called.get(itemId) ?? 0)
  );
}
