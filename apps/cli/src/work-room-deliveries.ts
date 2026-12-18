// The turns the work records ask for now (ADR-0700): one for each agent's conversation that is free,
// with the last words of the turn that made the change that calls, and the record as it is.
import {
  knownToCalledTurn,
  partyKey,
  pendingWorkCalls,
  sameParty,
  whyNotCalled,
  callMadeAt,
  shownResults,
  type WorkAgent,
  type WorkCall,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { approvedCommitsOf } from "./work-landed.js";
import { lastWorked, readable, resultCommits } from "./work-room-records.js";

import { crossedRelation, type CrossedRelation } from "./room-crossed-relation.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { callMessage, nameOf } from "./work-call-message.js";
import { workCallText } from "./work-call-text.js";
import { WorkCallTraces, type WorkOfferOutcome } from "./work-call-traces.js";
import { endHandedRunWaits, endWaitsRunOut, stopUnwaitedRunners } from "./work-room-waits.js";
import { closeLanded, endLandedWaits } from "./work-room-landing.js";
import { handedWaitDirectory, outputPath } from "./work-wait-files.js";
import type { TurnWords } from "./work-room-words.js";
import { keptWordsFor } from "./work-move-words.js";
import { LookContexts } from "./work-look-contexts.js";
import { LookSteps, type LookRead } from "./work-look-cost.js";
import { DeliverySenders, type DeliverySender } from "./work-delivery-senders.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

export type { DeliverySender } from "./work-delivery-senders.js";

const DELIVERY = /^wrk_([a-f0-9]{24})_([1-9][0-9]{0,8})$/u;

/** The same turn has the same ID in every process and after every restart. */
export function deliveryIdOf({ itemId, revision }: Pick<WorkCall, "itemId" | "revision">): string {
  return `wrk_${itemId.slice("pli_".length)}_${revision}`;
}

export function callOf(deliveryId: string): Pick<WorkCall, "itemId" | "revision"> | null {
  const match = DELIVERY.exec(deliveryId);
  return match === null ? null : { itemId: `pli_${match[1]!}`, revision: Number(match[2]) };
}

/** Every session of the agent in the conversation, the one prepared last at the end. */
function sessionsOf(context: RoomContext, agentId: string): readonly string[] {
  const all = context.agentSessions?.get(agentId) ?? [];
  const last = context.sessions.get(agentId);
  return last === undefined ? all : [...all.filter((id) => id !== last), last];
}

/** The calls one look gives out, how many repositories' records it read, and each step's time. */
export interface DueCalls extends Pick<LookRead, "steps" | "slowestMs"> {
  readonly calls: RoomDelivery[];
  readonly repositories: number;
}

/** A call to make, with the conversation and the sessions of the agent it calls. */
interface CallAt {
  readonly root: string;
  readonly ledger: WorkLedger;
  readonly call: WorkCall;
  readonly context: RoomContext;
  readonly opening: string | null;
  readonly sessions: readonly string[];
  readonly contexts: LookContexts;
}

/** The text a call starts or is told with, and who sent its words. */
interface CallMade {
  readonly text: string;
  readonly shown: readonly WorkRecord[];
  readonly sender: string | null;
  readonly relation: CrossedRelation | undefined;
}

/** A call that waits for the session of the turn that made its change, still writing. */
interface StillWriting {
  readonly writing: string;
}

/** Where the program of the record's run wait wrote, for the call its end makes (ADR-0730). */
function runWaitOutput(root: string, ledger: WorkLedger, itemId: string): string | null {
  const wait = ledger.waits.get(itemId);
  return wait?.on === "run" ? outputPath(handedWaitDirectory(root, itemId, wait.since)) : null;
}

/**
 * The owner's delegate, read only while a record the owner holds has a call to make that it did
 * not judge yet. A registry that does not read makes no call this pass and is reported, never
 * silent (rule_71ba2fb3); the record stays in the owner's list until a later pass reads it.
 */
export async function ownerDelegateOf(
  ports: Pick<WorkRoomPorts, "ownerDelegate">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkAgent | null> {
  const port = ports.ownerDelegate;
  if (port === undefined) return null;
  return port.of(root, ledger).catch((error: unknown) => {
    port.unreadable(root, error);
    return null;
  });
}

export class WorkDeliveries {
  /** By delivery: the sender of each turn this process made. */
  private readonly senders = new DeliverySenders();
  /** What became of each call at a look, said once per outcome of its revision (pli_14bd4574). */
  private readonly traces: WorkCallTraces;

  constructor(
    private readonly ports: WorkRoomPorts,
    /** The last words of the turns that made changes, as this process heard them end. */
    private readonly words: Pick<TurnWords, "of" | "writers">,
    /** Whether a session's ended turn still waits for what it started, and holds its calls back. */
    private readonly waits: (sessionId: string, ledger: WorkLedger) => boolean,
  ) {
    this.traces = new WorkCallTraces(
      ports.callTraced?.bind(ports),
      (id) => ports.sessionDigest(id),
      () => ports.now(),
    );
  }

  /**
   * Every call that may go out now, one for each agent's conversation, once waits ran out; none of
   * the repositories `held`, whose turns cut off before are not settled yet.
   */
  async due(held: ReadonlySet<string> = new Set()): Promise<DueCalls> {
    const made: RoomDelivery[] = [];
    let repositories = 0;
    const contexts = new LookContexts((id) => this.ports.contextOf(id));
    const steps = new LookSteps(() => this.ports.now());
    // Each repository's read is the first of its steps (pli_48ffcee4).
    const reads = {
      roots: () => this.ports.roots(),
      unreadable: (root: string, error: unknown) => this.ports.unreadable(root, error),
      ledger: (root: string) => {
        steps.nextRepository();
        return steps.time("read", () => this.ports.ledger(root));
      },
    };
    // What fails is said where it fails and stops only its own part of the look: a failure that
    // ended the whole look would leave every later call unsaid (pli_14bd4574).
    try {
      for await (const [root, read] of readable(reads, held)) {
        repositories += 1;
        await this.dueIn(root, read, made, contexts, steps).catch((error: unknown) =>
          this.ports.lookFailed?.(error),
        );
      }
    } catch (error) {
      this.ports.lookFailed?.(error);
    }
    return { calls: made, repositories, ...steps.read() };
  }

  /** The calls of one repository that may go out now, added to `made`, each step timed. */
  private async dueIn(
    root: string,
    read: WorkLedger,
    made: RoomDelivery[],
    contexts: LookContexts,
    steps: LookSteps,
  ): Promise<void> {
    // A commit that landed by the deadline meets its wait, even when the look comes after it.
    const landed = await steps.time("landed_waits", () => endLandedWaits(this.ports, root, read));
    const ranOut = await steps.time("waits_run_out", () =>
      endWaitsRunOut(this.ports, root, landed),
    );
    let ledger = await steps.time("handed_runs", () => endHandedRunWaits(this.ports, root, ranOut));
    await steps.time("runners", () => stopUnwaitedRunners(this.ports, root, ledger));
    ledger = await steps.time("close_landed", () => closeLanded(this.ports, root, ledger));
    const delegate = await steps.time("delegate", () => ownerDelegateOf(this.ports, root, ledger));
    await steps.time("calls", () => this.callsIn(root, ledger, delegate, made, contexts));
  }

  /** Of the calls pending in one repository, those that go out now, one for each agent, in `made`. */
  private async callsIn(
    root: string,
    ledger: WorkLedger,
    delegate: Awaited<ReturnType<typeof ownerDelegateOf>>,
    made: RoomDelivery[],
    contexts: LookContexts,
  ): Promise<void> {
    // By the agent's conversation: the call that went out to it at this look.
    const taken = new Map<string, WorkCall>();
    const now = this.ports.now();
    const pending = pendingWorkCalls(ledger, now, delegate);
    for (const call of pending) {
      const at = { root, dueAt: callMadeAt(ledger, call) };
      const ahead = taken.get(partyKey(call.agent));
      if (ahead !== undefined) {
        const behind = { itemId: ahead.itemId, revision: ahead.revision };
        await this.traces.note({ call, outcome: "queued", sessionId: null, behind, ...at });
        continue;
      }
      const turn = await this.deliveryOf(root, ledger, call, contexts).catch(
        async (error: unknown) => {
          await this.traces.note({ call, outcome: "failed", sessionId: null, error, ...at });
          return null;
        },
      );
      if (turn === null) continue;
      taken.set(partyKey(call.agent), call);
      made.push(turn);
    }
    // A call an earlier look found that this one does not list is said with why (pli_85032d49).
    this.traces.looked(root, pending, (call) => whyNotCalled(ledger, call, now, delegate));
  }

  private async deliveryOf(
    root: string,
    ledger: WorkLedger,
    call: WorkCall,
    contexts: LookContexts,
  ): Promise<RoomDelivery | null> {
    const traced = { root, dueAt: callMadeAt(ledger, call) };
    const context = await contexts.of(call.agent.workspaceId);
    if (context === null) {
      await this.traces.note({ call, outcome: "no_conversation", sessionId: null, ...traced });
      return null;
    }
    const { agentId, workspaceId } = call.agent;
    // A conversation the agent is opening holds nothing back: the call starts its first turn.
    const opening = await this.ports.opening(workspaceId, agentId);
    const sessions = opening === null ? sessionsOf(context, agentId) : [];
    // A turn of the agent runs: the call is offered to it, told at its next tool call (ADR-0700).
    // Before an ended turn that holds calls, which the running turn would otherwise keep waiting
    // until it ends too (pli_14bd4574): an offer starts no turn, so that end still comes first.
    const at = { root, ledger, call, context, opening, sessions, contexts };
    const running = sessions.filter((id) => this.ports.runs(id)).at(-1);
    if (running !== undefined) {
      const offer = await this.offer(at, running);
      await this.traces.note({ call, outcome: "running", sessionId: running, offer, ...traced });
      return null;
    }
    const held = sessions.find((id) => this.waits(id, ledger));
    if (held !== undefined) {
      await this.traces.note({ call, outcome: "held_end", sessionId: held, ...traced });
      return null;
    }
    // Its end is judged first, with its own words and on its own turn's calls (pli_3c0801e7); the
    // step that judges it gives this call out.
    const ending = sessions.find((id) => this.ports.judging(id));
    if (ending !== undefined) {
      await this.traces.note({ call, outcome: "end_unjudged", sessionId: ending, ...traced });
      return null;
    }
    const last = await lastWorked(this.ports, ledger, sessions);
    const sessionId = last ?? sessions.at(-1) ?? null;
    // Decided before the call is said to go out: a call held here after that went unsaid (Bora, #1740).
    if (this.ports.stopUnsaved(call.agent, sessionId)) {
      await this.traces.note({ call, outcome: "stop_unsaved", sessionId, ...traced });
      return null;
    }
    const made = await this.callOf(at);
    if ("writing" in made) {
      await this.traces.note({ call, outcome: "writing", sessionId: made.writing, ...traced });
      return null;
    }
    const deliveryId = deliveryIdOf(call);
    this.senders.keep(deliveryId, made.sender, made.text, made.relation);
    await this.traces.note({ call, outcome: "given", sessionId, ...traced });
    return { deliveryId, workspaceId, agentId, sessionId, text: made.text };
  }

  /**
   * Offers the call to the agent's running turn, once per revision; the call stays undelivered, so
   * one its turn does not take is called after the turn ends. An offer not written is reported, and
   * the call waits for the turn to end, as it does where no hook takes offers.
   */
  private async offer(at: CallAt, sessionId: string): Promise<WorkOfferOutcome> {
    const offers = this.ports.offers;
    if (offers === undefined) return "no_offers";
    const digest = await this.ports.sessionDigest(sessionId);
    if (digest === null) return "no_digest";
    // The turn knows its agent's own change, and is told of one to the record it is for beside its
    // rules (terminal-work-change.ts): their calls wait for the turn to end.
    if (knownToCalledTurn(at.ledger, at.call)) return "own_change";
    if (at.ledger.sessions.get(digest)?.itemId === at.call.itemId) return "own_record";
    try {
      if (await offers.has(digest, at.call)) return "kept";
      const made = await this.callOf(at);
      if ("writing" in made) return "writing";
      const { itemId, revision } = at.call;
      const shown = made.shown.map((item) => ({ itemId: item.itemId, revision: item.revision }));
      await offers.offer(digest, {
        itemId,
        revision,
        text: made.text,
        shown,
        offeredAt: this.ports.now(),
      });
      return "offered";
    } catch (error) {
      offers.failed(error);
      return "failed";
    }
  }

  /**
   * The text of the call, with who sent its words; the session still writing while the turn or
   * another agent's turn that made the change still writes, whose last words go with it.
   */
  private async callOf(at: CallAt): Promise<CallMade | StillWriting> {
    const { root, ledger, call, context, opening, sessions, contexts } = at;
    const record = ledger.records.get(call.itemId)!;
    const kept = this.words.of(ledger, record, call.agent);
    const by = kept?.by ?? ledger.causedBy.get(call.itemId);
    const causing = by === undefined ? null : await sessionOf(contexts, by);
    // The ledger notes a change time with every record it holds, from the event or else the record's
    // creation; the same fallback keeps the type honest.
    const since = ledger.changedAt.get(call.itemId) ?? record.createdAt;
    // The turn that made the call is still writing; its last message goes with it. Once kept, its
    // words do not wait for the agent's later turns (pli_51776478), and neither do words that were
    // lost: only a turn that ran when the change was written made it (pli_da69b098).
    const writing =
      causing !== null && !sessions.includes(causing) && this.ports.runs(causing, since);
    if (kept === null && writing) return { writing: causing };
    // Another agent's turn that changed the record still runs: its words go with the call, also
    // when a change of the called agent's own came after it (Bora, #1074).
    for (const { writer, at } of this.words.writers(ledger, call.itemId, call.agent)) {
      const session = await sessionOf(contexts, writer);
      if (session !== null && !sessions.includes(session) && this.ports.runs(session, at))
        return { writing: session };
    }
    const shown = shownResults(ledger, record);
    const called = ledger.called.get(call.itemId) ?? 0;
    const exchanges = (await this.ports.reasons?.(call.itemId)) ?? [];
    const reasons = keptWordsFor(exchanges, called, call.agent, "reason");
    // pli_d1c21572: an answer to the agent's question, kept with the record it answered.
    const answers = keptWordsFor(exchanges, called, call.agent, "answer");
    const message = await callMessage(
      (id) => contexts.of(id),
      { by, call, opening, kept: kept?.text ?? null },
      (addressed) => (causing === null ? null : this.ports.lastMessage(causing, since, addressed)),
    );
    const text = workCallText({
      ledger,
      record,
      shown,
      landed: await this.ports.landed(
        root,
        resultCommits([record, ...shown]),
        approvedCommitsOf(
          ledger,
          [record, ...shown].map(({ itemId }) => itemId),
        ),
      ),
      message,
      nameOf: (party) => nameOf(context, party),
      problems: reasons,
      answers,
      waitOutput: runWaitOutput(root, ledger, call.itemId),
    });
    // As `callMessage` names it: a change of the owner or of the called agent is Lervo's own word.
    const sender = by?.kind === "agent" && !sameParty(by, call.agent) ? by.agentId : null;
    const relation =
      message.source === undefined
        ? undefined
        : crossedRelation(
            context,
            (await contexts.of(message.source)) ?? { workspaceId: message.source },
          );
    return { text, shown, sender, relation };
  }

  /**
   * A call's turn reached its session: the record of it, with who sent the turn when this process
   * made it, so a transcript read later names them (pli_79b5ffe8).
   */
  async recorded(
    root: string,
    call: Pick<WorkCall, "itemId" | "revision">,
    digest: string | null,
  ): Promise<void> {
    const kept = this.senders.of(deliveryIdOf(call));
    const sender =
      kept === null ? {} : { fromAgentId: kept.fromAgentId, textDigest: kept.textDigest };
    await this.ports.move(
      root,
      (ledger) => ({
        ok: true,
        itemId: call.itemId,
        events:
          call.revision > (ledger.called.get(call.itemId) ?? 0)
            ? [
                {
                  type: "plan.work.called",
                  payload: { ...call, providerSessionDigest: digest, ...sender },
                },
              ]
            : [],
      }),
      digest,
    );
  }

  /** The sender of a turn this process made, as its envelope names it; null for Lervo's own. */
  senderOf(deliveryId: string): DeliverySender | null {
    return this.senders.of(deliveryId);
  }
}

/** The session the agent works in, in its conversation as the look loaded it. */
async function sessionOf(contexts: LookContexts, party: WorkParty): Promise<string | null> {
  if (party.kind !== "agent") return null;
  return (await contexts.of(party.workspaceId))?.sessions.get(party.agentId) ?? null;
}
