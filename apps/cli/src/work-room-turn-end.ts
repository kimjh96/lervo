// What one turn's end writes (ADR-0700): the record the turn was for is judged, and the names its
// last words said are written in the same write: the ones no open record backs are kept for the
// sender's next turn, and the backed ones are listed with their records, so a surface shows each as
// the hand-over it goes with (rule_5a63f674). A name calls nobody; this end also clears what the
// sender's last end kept (decided 2026-12-02). An end that waits for its command or subagent has its
// names judged when it arrives, since its words go out with what it called then (pli_5258517c).
import {
  endWorkTurn,
  ownerStopped,
  sameParty,
  turnNames,
  withTurnNames,
  type WorkAgent,
  type WorkLanded,
  type NamedInTurn,
  type WorkLedger,
  type WorkMove,
  type WorkTurnEnd,
  type WorkTurnEnding,
} from "@lervo/repository-knowledge";

import { mentionedAgents } from "./room-mentions.js";
import { landedOf, type WorkRoomPorts } from "./work-room-deliveries.js";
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
  /** When the turn started, when this process saw it start; earlier changes back none of its names. */
  readonly since: string | null;
  /** The names were judged when the end arrived, while its command still ran. */
  readonly namesJudged: boolean;
}

type NamesInput = Pick<
  TurnEndInput,
  "agent" | "turn" | "text" | "team" | "providerSessionDigest" | "since"
>;

function namedIn(input: NamesInput): NamedInTurn {
  return {
    agent: input.agent,
    named: input.text === null ? [] : mentionedAgents(input.text, input.team),
    itemId: input.turn?.itemId ?? null,
    providerSessionDigest: input.providerSessionDigest,
    since: input.since,
  };
}

/** The names of a turn's last words alone, for an end whose judgment waits. */
function turnNamesMove(ledger: WorkLedger, input: NamesInput): WorkMove {
  return withTurnNames(
    { ok: true, itemId: input.agent.workspaceId, events: [] },
    ledger,
    namedIn(input),
  );
}

function turnEndMove(ledger: WorkLedger, input: TurnEndInput): WorkMove {
  const { agent, turn, ending } = input;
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
  return input.namesJudged ? judged : withTurnNames(judged, ledger, namedIn(input));
}

/** Whether the turn's agent gave the result of the work the turn was for. */
function gaveResult(ledger: WorkLedger, agent: WorkAgent, itemId: string): boolean {
  const record = ledger.records.get(itemId);
  return (
    record !== undefined &&
    record.result !== null &&
    sameParty(record.worker, agent) &&
    record.revision > (ledger.called.get(itemId) ?? 0)
  );
}

type TurnEndPorts = Pick<
  WorkRoomPorts,
  "changedFiles" | "landed" | "ledger" | "mentioned" | "move" | "note" | "sessionDigest"
>;

/** Where a turn ended: its session, its agent, the team its words may name, and what it was for. */
export interface TurnAt {
  readonly root: string;
  readonly sessionId: string;
  readonly agent: WorkAgent;
  readonly team: TurnEndInput["team"];
  readonly turn: (NonNullable<TurnEndInput["turn"]> & { readonly startedMs: number }) | null;
}

/** When the turn started, when this process saw it start. */
const sinceOf = (turn: TurnAt["turn"]): string | null =>
  turn === null || turn.startedMs <= 0 ? null : new Date(turn.startedMs).toISOString();

/** Tells the sender's conversation what its saved names went with. */
function mention(ports: TurnEndPorts, sessionId: string, saved: WorkMove): void {
  const backed = saved.ok ? turnNames(saved.events) : null;
  if (backed !== null) ports.mentioned(sessionId, backed);
}

/** Saves the names of an end whose judgment waits for its command or subagent. */
export async function saveTurnNames(
  ports: TurnEndPorts,
  { root, sessionId, agent, team, turn }: TurnAt,
  text: string | null,
): Promise<void> {
  const providerSessionDigest = await ports.sessionDigest(sessionId);
  const saved = await ports.move(root, (ledger) =>
    turnNamesMove(ledger, { agent, turn, text, team, providerSessionDigest, since: sinceOf(turn) }),
  );
  mention(ports, sessionId, saved);
}

/** Judges and saves a turn's end, with its names unless they were saved when it arrived. */
export async function saveTurnEnd(
  ports: TurnEndPorts,
  { root, sessionId, agent, team, turn }: TurnAt,
  { end, text }: { readonly end: WorkTurnEnding; readonly text: string | null },
  namesJudged: boolean,
): Promise<void> {
  const changedFiles = turn !== null && (await ports.changedFiles(sessionId, turn.startedMs));
  const gave =
    turn !== null &&
    end.kind === "normal" &&
    text !== null &&
    gaveResult(await ports.ledger(root), agent, turn.itemId);
  const providerSessionDigest = await ports.sessionDigest(sessionId);
  const shown = turn === null ? [] : [turn.itemId, ...turn.shown.map(({ itemId }) => itemId)];
  const landed = await landedOf(ports, root, shown);
  const saved = await ports.move(root, (ledger) =>
    turnEndMove(ledger, {
      agent,
      turn,
      ending: end,
      changedFiles,
      landed,
      text,
      team,
      providerSessionDigest,
      since: sinceOf(turn),
      namesJudged,
    }),
  );
  mention(ports, sessionId, saved);
  if (gave) ports.note(root, agent, turn.itemId, text);
}
