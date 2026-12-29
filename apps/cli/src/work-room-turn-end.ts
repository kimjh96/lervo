// What one turn's end writes (ADR-0700): the record the turn was for is judged, and the names its
// messages said are written in the same write: the ones no open record backs are kept for the
// sender's next turn, and the backed ones are listed with their records, so a surface shows each as
// the hand-over it goes with (rule_5a63f674). A name calls nobody; this end also clears what the
// sender's last end kept (decided 2026-12-02). An end that waits for its command or subagent has its
// names judged when it arrives, since its words go out with what it called then (pli_5258517c).
import {
  type BackedName,
  endToldCalls,
  endWorkTurn,
  foldWorkLedger,
  MAXIMUM_BACKED_NAMES,
  nextStepsOfTurn,
  ownerStopped,
  pushedHeadEvents,
  shownNextSteps,
  turnNames,
  withHeldEnd,
  withTurnNames,
  type WorkAgent,
  type WorkLanded,
  type NamedInTurn,
  type WorkLedger,
  type WorkMove,
  type WorkPushedHead,
  type WorkToldCall,
  type WorkTurnEnd,
  type WorkTurnEnding,
  type OnMain,
  waitForBackground,
} from "@lervo/repository-knowledge";

import { mentionedAgents } from "./room-mentions.js";
import { settlePushes } from "./work-pushed-checks.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { landedOf } from "./work-room-records.js";
import { onMainOf } from "./work-room-landing.js";
import type { StepTimes } from "./work-step-times.js";
import type { TurnEndStep } from "./work-turn-end-cost.js";
import type { TeamAgent } from "./workspace-participants.js";

export interface TurnEndInput {
  readonly agent: WorkAgent;
  /** The record the turn was for and what it was shown; null when this process cannot say. */
  readonly turn: Pick<WorkTurnEnd, "itemId" | "shown"> | null;
  readonly ending: WorkTurnEnding;
  /** Whether the turn's agent committed files; null when nobody could read it (pli_16a8adf0). */
  readonly changedFiles: boolean | null;
  /** What the merge commits of the results the turn was shown landed. */
  readonly landed: WorkLanded;
  /** Which of their commits the default branch holds; null where nothing reads Git (ADR-0737). */
  readonly onMain: OnMain;
  /** The turn's last words; only the agents they name are kept, never the words. */
  readonly text: string | null;
  /**
   * Every message of the turn that may name an agent, the last words too: a name in an earlier
   * message is the turn's as well (pli_6e2c6336). Only the agents they name are kept.
   */
  readonly said: readonly string[];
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
  /** The session's provider, whose account a usage limit is: its normal answer ends all of them. */
  readonly provider?: string;
  /** What the turn's checkout pushed (ADR-0789); a whole or held end keeps it with its record. */
  readonly pushed?: readonly WorkPushedHead[];
  /**
   * The calls the turn was told at its tool calls (ADR-0700); a whole or held end records them as
   * called and judges their records as the turn's own.
   */
  readonly told?: readonly WorkToldCall[];
  /** The owner's messages the turn read and answered; a names part leaves them to the end. */
  readonly answered?: readonly string[];
}

/**
 * Which part of a turn's end is saved. `whole`: the end and its names. `names`: only the names, on
 * the records as the end would leave them now, for an end held while its command or subagent runs.
 * `held`: that end later, without names; what its own move calls leaves the kept names.
 */
export type TurnEndPart = "whole" | "names" | "held";

const NAME_EVENTS: ReadonlySet<string> = new Set(["plan.work.backed", "plan.work.unbacked"]);

/** The agents the turn's messages name, in the order the turn first named them. */
export function namedInTurn(
  { text, said }: Pick<TurnEndInput, "text" | "said">,
  team: TurnEndInput["team"],
): string[] {
  const messages = text === null || said.includes(text) ? said : [...said, text];
  return [...new Set(messages.flatMap((message) => mentionedAgents(message, team)))];
}

function namedIn(input: TurnEndInput): NamedInTurn {
  return {
    agent: input.agent,
    named: namedInTurn(input, input.team),
    itemId: input.turn?.itemId ?? null,
    providerSessionDigest: input.providerSessionDigest,
    since: input.since,
  };
}

function turnEndMove(ledger: WorkLedger, input: TurnEndInput): WorkMove {
  const { agent, turn, ending, part } = input;
  const heldSince = part === "whole" ? null : input.heldSince;
  // The turn has not stopped while what it started runs: the core records that it waits.
  const wait =
    part === "names" && turn !== null && heldSince !== null
      ? waitForBackground(ledger, { itemId: turn.itemId, agent, now: heldSince })
      : [];
  const base = wait.length === 0 ? ledger : foldWorkLedger(wait, ledger);
  // Only an end that recorded a wait is judged as the end of it.
  const judgedSince = part === "names" && wait.length === 0 ? null : heldSince;
  const end = {
    agent,
    // What the turn was told while it ran (ADR-0700); a names part leaves it to the end.
    told: part === "names" ? [] : (input.told ?? []),
    answered: part === "names" ? [] : (input.answered ?? []),
    ending,
    changedFiles: input.changedFiles,
    landed: input.landed,
    onMain: input.onMain,
    heldSince: judgedSince,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
  };
  // A turn for no record still records what it was told, so no call is told and called again.
  const judged =
    turn !== null
      ? endWorkTurn(base, { ...end, itemId: turn.itemId, shown: turn.shown })
      : ending.kind === "stopped"
        ? ownerStopped(base, agent)
        : endToldCalls(base, end);
  const named = namedIn(input);
  if (part === "held")
    return withPushes(withHeldEnd(judged, base, named, input.namesSaved), base, input);
  const whole = withTurnNames(judged, base, named);
  if (part === "whole") return withPushes(whole, base, input);
  if (!whole.ok) return whole;
  return {
    ...whole,
    events: [...wait, ...whole.events.filter(({ type }) => NAME_EVENTS.has(type))],
  };
}

/** A turn end's move with the events that keep the turn's pushed heads with its record (ADR-0789). */
function withPushes(move: WorkMove, base: WorkLedger, input: TurnEndInput): WorkMove {
  if (!move.ok || input.pushed === undefined || input.pushed.length === 0) return move;
  const pushed = pushedHeadEvents(base, {
    agent: input.agent,
    itemId: input.turn?.itemId ?? null,
    heads: input.pushed,
  });
  return pushed.length === 0 ? move : { ...move, events: [...pushed, ...move.events] };
}

type TurnEndPorts = Pick<
  WorkRoomPorts,
  | "changedFiles"
  | "commitsUnknown"
  | "landed"
  | "keepPushed"
  | "ledger"
  | "mentioned"
  | "nextNamed"
  | "move"
  | "offers"
  | "onMain"
  | "pushed"
  | "pushesUnknown"
  | "sessionDigest"
>;

/** Where a turn ended: its session, its agent, the team its words may name, and what it was for. */
export interface TurnAt {
  readonly root: string;
  readonly sessionId: string;
  readonly agent: WorkAgent;
  readonly team: TurnEndInput["team"];
  readonly turn: (NonNullable<TurnEndInput["turn"]> & { readonly startedMs: number | null }) | null;
  /** The session's provider, when the room knows it. */
  readonly provider?: string;
}

/**
 * From when the turn's commits count as brought to the records it is judged on: its start, or, for a
 * turn for no record, the earliest call it was told, since it knew of none of that work before
 * (Orin, pli_8d06640b). Null when nobody saw the turn begin.
 */
function commitsCountFrom(turn: TurnAt["turn"], told: readonly WorkToldCall[]): number | null {
  if (turn !== null) return turn.startedMs;
  return Math.min(...told.map(({ toldAt }) => Date.parse(toldAt)));
}

/** When the turn started, when this process saw it start. */
const sinceOf = (turn: TurnAt["turn"]): string | null =>
  turn === null || turn.startedMs === null ? null : new Date(turn.startedMs).toISOString();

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

/**
 * Tells the conversation which records the ended turn named as its next steps (ADR-0731), each
 * with who gave it, who holds it, and its title, so the line is drawn whole when it arrives. A turn
 * that named none, or whose start or session is not known, tells nothing; a read that fails tells
 * nothing either, since the line only shows what was recorded.
 */
async function tellNextSteps(
  ports: TurnEndPorts,
  root: string,
  sessionId: string,
  at: {
    readonly agent: WorkAgent;
    readonly turn: TurnAt["turn"];
    readonly providerSessionDigest: string | null;
  },
): Promise<void> {
  const since = sinceOf(at.turn);
  if (ports.nextNamed === undefined || since === null || at.providerSessionDigest === null) return;
  const ledger = await ports.ledger(root).catch(() => null);
  const next =
    ledger === null ? null : nextStepsOfTurn(ledger, at.providerSessionDigest, since, at.agent);
  if (ledger !== null && next !== null) ports.nextNamed(sessionId, shownNextSteps(ledger, next));
}

/**
 * The calls the session's turn was told at its tool calls (ADR-0700). Offers that do not read are
 * reported, and their calls are called again after the turn.
 */
async function toldIn(ports: TurnEndPorts, digest: string | null): Promise<WorkToldCall[]> {
  const { offers } = ports;
  if (offers === undefined || digest === null) return [];
  return offers.told(digest).catch((error: unknown) => {
    offers.failed(error);
    return [];
  });
}

/** Removes the session's offers once its end is saved; one not removed is reported. */
async function clearOffers(ports: TurnEndPorts, digest: string | null): Promise<void> {
  const { offers } = ports;
  if (offers === undefined || digest === null) return;
  await offers.clear(digest).catch((error: unknown) => offers.failed(error));
}

/** The records the saved end changed itself. */
const changedBy = (saved: WorkMove): string[] =>
  saved.ok
    ? saved.events.flatMap((event) =>
        event.type === "plan.work.changed" ? [event.payload.record.itemId] : [],
      )
    : [];

/**
 * Judges a turn's end and saves the part of it that is due. Answers the backed names its line said,
 * or null when it sent none, whether a names part recorded that the turn waits for what it started,
 * and the records the end changed. For a held end, `held.earlier` is what its line said when it
 * arrived, undefined when its names were not saved then, and `held.since` is when it arrived, when
 * that recorded its wait.
 */
export async function saveTurnEnd(
  ports: TurnEndPorts,
  { root, sessionId, agent, team, turn, provider }: TurnAt,
  {
    end,
    text,
    said,
    answered = [],
  }: Pick<TurnEndInput, "text" | "said" | "answered"> & { readonly end: WorkTurnEnding },
  part: TurnEndPart,
  held: { readonly earlier?: readonly BackedName[]; readonly since: string | null } = {
    since: null,
  },
  steps: Pick<StepTimes<TurnEndStep>, "time"> = { time: (_step, run) => run() },
): Promise<{
  readonly said: BackedName[] | null;
  readonly waited: boolean;
  readonly changed: readonly string[];
}> {
  const providerSessionDigest = await ports.sessionDigest(sessionId);
  // A names part leaves the calls its turn was told to the part that ends the turn.
  const told =
    part === "names" ? [] : await steps.time("told", () => toldIn(ports, providerSessionDigest));
  // A turn for no record that was told nothing is judged on no record, so none of its commits count.
  const read =
    turn === null && told.length === 0
      ? false
      : await steps.time("commits", () =>
          ports.changedFiles(sessionId, commitsCountFrom(turn, told)),
        );
  const changedFiles = typeof read === "boolean" ? read : null;
  if (typeof read !== "boolean")
    ports.commitsUnknown?.({
      itemId: turn?.itemId ?? null,
      agentId: agent.agentId,
      session: providerSessionDigest,
      reason: read.unknown,
      ...(read.error === undefined ? {} : { error: read.error }),
    });
  // A turn for no record is judged on what it was told too.
  const shown = [
    ...(turn === null ? [] : [turn.itemId, ...turn.shown.map(({ itemId }) => itemId)]),
    ...told.flatMap((call) => [call.itemId, ...call.shown.map(({ itemId }) => itemId)]),
  ];
  const landed = await steps.time("landed", () => landedOf(ports, root, shown));
  const onMain = await steps.time("on_main", () => onMainOf(ports, root, shown));
  // A names part keeps no heads: its held part, which ends the turn, reads them. One that could not
  // be read keeps none and is logged; its marker stays for the next end (pli_9fdc9c26).
  const pushesUnknown = (error: unknown) =>
    ports.pushesUnknown?.({
      itemId: turn?.itemId ?? null,
      agentId: agent.agentId,
      session: providerSessionDigest,
      error,
    });
  const pushes =
    part === "names"
      ? null
      : await steps.time(
          "pushed",
          async () =>
            (await ports.pushed?.(sessionId).catch((error: unknown) => {
              pushesUnknown(error);
              return null;
            })) ?? null,
        );
  const decide = (ledger: WorkLedger): WorkMove =>
    turnEndMove(ledger, {
      agent,
      turn,
      ending: end,
      changedFiles,
      landed,
      onMain,
      text,
      said,
      team,
      providerSessionDigest,
      since: sinceOf(turn),
      part,
      heldSince: held.since,
      namesSaved: held.earlier !== undefined,
      ...(pushes === null ? {} : { pushed: pushes.heads }),
      ...(provider === undefined ? {} : { provider }),
      told,
      answered,
    });
  const saved = await steps.time("move", () => ports.move(root, decide));
  // What the turn did not take is called after it, as without the hook.
  if (saved.ok && part !== "names") await clearOffers(ports, providerSessionDigest);
  // A marker whose heads were not written stays for the next end.
  if (saved.ok && pushes !== null)
    await settlePushes(pushes, { root, agent }, { ...ports, failed: pushesUnknown });
  const shownNames = mention(ports, sessionId, saved, part, held.earlier);
  if (part !== "held")
    await steps.time("next", () =>
      tellNextSteps(ports, root, sessionId, { agent, turn, providerSessionDigest }),
    );
  const waited =
    saved.ok &&
    saved.events.some(
      (event) => event.type === "plan.work.waiting" && event.payload.ended === null,
    );
  return { said: shownNames, waited, changed: changedBy(saved) };
}
