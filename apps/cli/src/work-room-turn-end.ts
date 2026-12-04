// What one turn's end writes (ADR-0700): the record the turn was for is judged, and the names its
// last words said are written in the same write: the ones no open record backs are kept for the
// sender's next turn, and the backed ones are listed with their records, so a surface shows each as
// the hand-over it goes with (rule_5a63f674). A name calls nobody; this end also clears what the
// sender's last end kept (decided 2026-12-02). An end that waits for its command or subagent has its
// names judged when it arrives, since its words go out with what it called then (pli_5258517c).
// The first line of words that named an agent no record backs is kept for that agent's next turn,
// once, and calls nobody (pli_7cb8f4ac).
import {
  type BackedName,
  endWorkTurn,
  foldWorkLedger,
  MAXIMUM_BACKED_NAMES,
  ownerStopped,
  sameParty,
  turnNames,
  withHeldEnd,
  withTurnNames,
  type WorkAgent,
  type WorkLanded,
  type NamedInTurn,
  type WorkLedger,
  type WorkMove,
  type WorkTurnEnd,
  type WorkTurnEnding,
  waitForBackground,
} from "@lervo/repository-knowledge";

import { mentionedAgents } from "./room-mentions.js";
import { textMentionsOf } from "./text-mentions.js";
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
  readonly part: TurnEndPart;
  /**
   * For an end held while its command or subagent runs: when it arrived. Its names part starts the
   * wait for that work, and its held part is judged as the end of that wait (pli_cd30d7e1).
   */
  readonly heldSince: string | null;
  /** For a held end: its names were saved when it arrived, so the names kept are its own. */
  readonly namesSaved: boolean;
}

/**
 * Which part of a turn's end is saved. `whole`: the end and its names. `names`: only the names, on
 * the records as the end would leave them now, for an end held while its command or subagent runs.
 * `held`: that end later, without names; what its own move calls leaves the kept names.
 */
export type TurnEndPart = "whole" | "names" | "held";

const NAME_EVENTS: ReadonlySet<string> = new Set(["plan.work.backed", "plan.work.unbacked"]);

function namedIn(input: TurnEndInput): NamedInTurn {
  return {
    agent: input.agent,
    named: input.text === null ? [] : mentionedAgents(input.text, input.team),
    itemId: input.turn?.itemId ?? null,
    providerSessionDigest: input.providerSessionDigest,
    since: input.since,
  };
}

function turnEndMove(ledger: WorkLedger, input: TurnEndInput): WorkMove {
  const { agent, turn, ending, part } = input;
  const nothing: WorkMove = { ok: true, itemId: agent.workspaceId, events: [] };
  const heldSince = part === "whole" ? null : input.heldSince;
  // The turn has not stopped while what it started runs: the core records that it waits.
  const wait =
    part === "names" && turn !== null && heldSince !== null
      ? waitForBackground(ledger, { itemId: turn.itemId, agent, now: heldSince })
      : [];
  const base = wait.length === 0 ? ledger : foldWorkLedger(wait, ledger);
  // Only an end that recorded a wait is judged as the end of it.
  const judgedSince = part === "names" && wait.length === 0 ? null : heldSince;
  const judged =
    turn !== null
      ? endWorkTurn(base, {
          agent,
          itemId: turn.itemId,
          shown: turn.shown,
          ending,
          changedFiles: input.changedFiles,
          landed: input.landed,
          heldSince: judgedSince,
        })
      : ending.kind === "stopped"
        ? ownerStopped(base, agent)
        : nothing;
  const named = namedIn(input);
  if (part === "held") return withHeldEnd(judged, base, named, input.namesSaved);
  const whole = withTurnNames(judged, base, named);
  if (part === "whole" || !whole.ok) return whole;
  return {
    ...whole,
    events: [...wait, ...whole.events.filter(({ type }) => NAME_EVENTS.has(type))],
  };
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
  | "changedFiles"
  | "keepMentions"
  | "landed"
  | "ledger"
  | "mentioned"
  | "move"
  | "note"
  | "now"
  | "sessionDigest"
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

/**
 * Tells the sender's conversation what its saved names went with. A held end's line went out when it
 * arrived, and is sent again only when the end backs a name it kept (pli_9b55c606): the ADE takes
 * the newest line for a message, so the new one carries the names `earlier` backed too.
 */
function mention(
  ports: TurnEndPorts,
  sessionId: string,
  saved: WorkMove,
  part: TurnEndPart,
  earlier: readonly BackedName[] | undefined,
): BackedName[] | null {
  const backed = saved.ok ? turnNames(saved.events) : null;
  if (part !== "held") {
    if (backed !== null) ports.mentioned(sessionId, backed);
    return backed;
  }
  // No line went out when it arrived, so none is corrected (Bora, #1038).
  if (earlier === undefined || backed === null || backed.length === 0) return null;
  const known = new Set(earlier.map(({ agentId }) => agentId));
  const all = [...earlier, ...backed.filter(({ agentId }) => !known.has(agentId))].slice(
    0,
    MAXIMUM_BACKED_NAMES,
  );
  ports.mentioned(sessionId, all);
  return all;
}

/** The names the saved end left unbacked, as its own `plan.work.unbacked` says. */
function unbackedOf(saved: WorkMove): readonly string[] {
  if (!saved.ok) return [];
  const event = saved.events.findLast(({ type }) => type === "plan.work.unbacked");
  return event?.type === "plan.work.unbacked" ? event.payload.named : [];
}

/**
 * Keeps the first line of the words for each agent they named and no record backed. A held end's
 * names were judged, and kept, when it arrived. One that cannot be kept is not shown; the sender's
 * own next turn still says the name called nobody.
 */
async function keepUnbacked(
  ports: TurnEndPorts,
  { agent, team }: Pick<TurnAt, "agent" | "team">,
  saved: WorkMove,
  text: string | null,
  part: TurnEndPart,
): Promise<void> {
  const named = unbackedOf(saved);
  if (part === "held" || text === null || named.length === 0) return;
  const name = team.find(({ agentId }) => agentId === agent.agentId)?.displayName ?? agent.agentId;
  const from = { agentId: agent.agentId, workspaceId: agent.workspaceId, name };
  const mentions = textMentionsOf({ from, named, sentAt: ports.now(), text });
  await ports.keepMentions(mentions).catch(() => undefined);
}

/**
 * Judges a turn's end and saves the part of it that is due. Answers the backed names its line said,
 * or null when it sent none, and whether a names part recorded that the turn waits for what it
 * started. For a held end, `held.earlier` is what its line said when it arrived, undefined when its
 * names were not saved then, and `held.since` is when it arrived, when that recorded its wait.
 */
export async function saveTurnEnd(
  ports: TurnEndPorts,
  { root, sessionId, agent, team, turn }: TurnAt,
  { end, text }: { readonly end: WorkTurnEnding; readonly text: string | null },
  part: TurnEndPart,
  held: { readonly earlier?: readonly BackedName[]; readonly since: string | null } = {
    since: null,
  },
): Promise<{ readonly said: BackedName[] | null; readonly waited: boolean }> {
  const changedFiles = turn !== null && (await ports.changedFiles(sessionId, turn.startedMs));
  const gave =
    part !== "names" &&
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
      part,
      heldSince: held.since,
      namesSaved: held.earlier !== undefined,
    }),
  );
  const said = mention(ports, sessionId, saved, part, held.earlier);
  await keepUnbacked(ports, { agent, team }, saved, text, part);
  if (gave) ports.note(root, agent, turn.itemId, text);
  const waited =
    saved.ok &&
    saved.events.some(
      (event) => event.type === "plan.work.waiting" && event.payload.ended === null,
    );
  return { said, waited };
}
