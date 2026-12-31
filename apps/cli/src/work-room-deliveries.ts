// The turns the work records ask for now (ADR-0700): one for each agent's conversation that is free,
// with the last words of the turn that made the change that calls, and the record as it is.
import {
  callMadeAt,
  bringsNewResult,
  knownToCalledTurn,
  partyKey,
  pendingWorkCalls,
  whyNotCalled,
  type WorkAgent,
  type WorkCall,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { lastWorkedWithContinued } from "./session-lineage.js";
import { CallTexts, type CallAt } from "./work-call-made.js";
import { type MemoryPass, TurnMemoryGate } from "./turn-memory-gate.js";
import { WorkCallTraces, type WorkOfferOutcome } from "./work-call-traces.js";
import { DeliverySenders, type DeliverySender } from "./work-delivery-senders.js";
import type { LookContexts } from "./work-look-contexts.js";
import type { CallsMeter, LookStep } from "./work-look-cost.js";
import { LookSessions } from "./work-look-sessions.js";
import { closeLanded, endLandedWaits } from "./work-room-landing.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { lastWorked } from "./work-room-records.js";
import { endHandedRunWaits, endWaitsRunOut, stopUnwaitedRunners } from "./work-room-waits.js";
import type { TurnWords } from "./work-room-words.js";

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

/** What the calls of one repository read at a look, each once, and where their time is counted. */
interface CallReads {
  readonly contexts: LookContexts;
  readonly known: LookSessions;
  readonly meter: CallsMeter;
}

/** Runs a step of a look and counts its time. */
type TimeStep = <T>(step: LookStep, run: () => Promise<T>) => Promise<T>;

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
  /** Which turns wait until this computer has memory for them. */
  readonly memory: TurnMemoryGate;
  /** What each call says as it goes out. */
  private readonly texts: CallTexts;

  constructor(
    private readonly ports: WorkRoomPorts,
    /** The last words of the turns that made changes, as this process heard them end. */
    words: Pick<TurnWords, "of" | "writers">,
    /** Whether a session's ended turn still waits for what it started, and holds its calls back. */
    private readonly waits: (sessionId: string, ledger: WorkLedger) => boolean,
  ) {
    this.traces = new WorkCallTraces(
      ports.callTraced?.bind(ports),
      (id) => ports.sessionDigest(id),
      () => ports.now(),
    );
    this.texts = new CallTexts(ports, words);
    this.memory = new TurnMemoryGate(ports.memory, () => ports.now());
  }

  /**
   * Settles the waits of one repository that ended, before its calls are looked at. Answers whether
   * a runner there may still run ({@link stopUnwaitedRunners}).
   */
  async settleWaits(root: string, read: WorkLedger, time: TimeStep): Promise<boolean> {
    // A commit that landed by the deadline meets its wait, even when the look comes after it.
    const landed = await time("landed_waits", () => endLandedWaits(this.ports, root, read));
    const ranOut = await time("waits_run_out", () => endWaitsRunOut(this.ports, root, landed));
    const ledger = await time("handed_runs", () => endHandedRunWaits(this.ports, root, ranOut));
    const runnersLeft = await time("runners", () => stopUnwaitedRunners(this.ports, root, ledger));
    await time("close_landed", () => closeLanded(this.ports, root, ledger));
    return runnersLeft;
  }

  /** The calls of one repository that may go out now, one for each agent's conversation. */
  async due(
    root: string,
    ledger: WorkLedger,
    contexts: LookContexts,
    meter: CallsMeter,
  ): Promise<RoomDelivery[]> {
    const delegate = await meter.step("delegate", () => ownerDelegateOf(this.ports, root, ledger));
    const reads = { contexts, known: new LookSessions(this.ports), meter };
    return meter.step("calls", () => this.callsIn(root, ledger, delegate, reads));
  }

  /** Of the calls pending in one repository, those that go out now, one for each agent. */
  private async callsIn(
    root: string,
    ledger: WorkLedger,
    delegate: Awaited<ReturnType<typeof ownerDelegateOf>>,
    reads: CallReads,
  ): Promise<RoomDelivery[]> {
    const made: RoomDelivery[] = [];
    // By the agent's conversation: the call that went out to it at this look.
    const taken = new Map<string, WorkCall>();
    const now = this.ports.now();
    const pending = pendingWorkCalls(ledger, now, delegate);
    reads.meter.pending(pending.length);
    const memory = this.memory.pass(root);
    for (const call of pending) {
      const at = { root, dueAt: callMadeAt(ledger, call) };
      const ahead = taken.get(partyKey(call.agent));
      if (ahead !== undefined) {
        const behind = { itemId: ahead.itemId, revision: ahead.revision };
        await this.traces.note({ call, outcome: "queued", sessionId: null, behind, ...at });
        continue;
      }
      const turn = await this.deliveryOf(root, ledger, call, reads, memory).catch(
        async (error: unknown) => {
          await this.traces.note({ call, outcome: "failed", sessionId: null, error, ...at });
          return null;
        },
      );
      if (turn === null) continue;
      taken.set(partyKey(call.agent), call);
      made.push(turn);
    }
    memory.over();
    // A call an earlier look found that this one does not list is said with why (pli_85032d49).
    this.traces.looked(root, pending, (call) => whyNotCalled(ledger, call, now, delegate));
    return made;
  }

  private async deliveryOf(
    root: string,
    ledger: WorkLedger,
    call: WorkCall,
    reads: CallReads,
    memory: MemoryPass,
  ): Promise<RoomDelivery | null> {
    const traced = { root, dueAt: callMadeAt(ledger, call) };
    const { contexts, known, meter } = reads;
    const context = await meter.part("conversations", () => contexts.of(call.agent.workspaceId));
    if (context === null) {
      await this.traces.note({ call, outcome: "no_conversation", sessionId: null, ...traced });
      return null;
    }
    const { agentId, workspaceId } = call.agent;
    // A conversation the agent is opening holds nothing back: the call starts its first turn.
    const opening = await meter.part("sessions", () => known.opening(call.agent));
    const sessions = opening === null ? sessionsOf(context, agentId) : [];
    // A turn of the agent runs: the call is offered to it, told at its next tool call (ADR-0700).
    // Before an ended turn that holds calls, which the running turn would otherwise keep waiting
    // until it ends too (pli_14bd4574): an offer starts no turn, so that end still comes first.
    const at = { root, ledger, call, context, opening, sessions, contexts };
    const running = sessions.filter((id) => this.ports.runs(id)).at(-1);
    if (running !== undefined) {
      const offer = await this.offer(at, running, reads);
      await this.traces.note({ call, outcome: "running", sessionId: running, offer, ...traced });
      return null;
    }
    const held = sessions.find((id) => this.waits(id, ledger));
    if (held !== undefined) {
      await this.traces.note({ call, outcome: "held_end", sessionId: held, ...traced });
      return null;
    }
    // Its end is judged first, with its own words and on its own turn's calls (pli_3c0801e7); the
    // step that judges it asks for the look that gives this call out.
    const ending = sessions.find((id) => this.ports.judging(id));
    if (ending !== undefined) {
      await this.traces.note({ call, outcome: "end_unjudged", sessionId: ending, ...traced });
      return null;
    }
    const last = await meter.part("sessions", () =>
      lastWorkedWithContinued(sessions, context.continuedSessions ?? new Map(), (sessionIds) =>
        lastWorked(known, ledger, sessionIds),
      ),
    );
    const sessionId = last ?? sessions.at(-1) ?? null;
    // Decided before the call is said to go out: a call held here after that went unsaid (Bora, #1740).
    if (this.ports.stopUnsaved(call.agent, sessionId)) {
      await this.traces.note({ call, outcome: "stop_unsaved", sessionId, ...traced });
      return null;
    }
    const made = await meter.part("texts", () => this.texts.of(at));
    if ("writing" in made) {
      await this.traces.note({ call, outcome: "writing", sessionId: made.writing, ...traced });
      return null;
    }
    // Last, as a turn that need not wait counts as started.
    if (await memory.holds(call, sessionId)) {
      await this.traces.note({ call, outcome: "memory", sessionId, ...traced });
      return null;
    }
    const deliveryId = deliveryIdOf(call);
    this.senders.keep(deliveryId, made.sender, made.text, made.relation);
    await this.traces.note({ call, outcome: "given", sessionId, ...traced });
    return { deliveryId, workspaceId, agentId, sessionId, text: made.text };
  }

  /**
   * Offers the call to the agent's running turn, once per revision; the call stays undelivered, so
   * one its turn does not take is called after the turn ends. An offer the session has no place for
   * is said so and offered again at a later look. One not written is reported, and the call waits
   * for the turn to end, as it does where no hook takes offers.
   */
  private async offer(
    at: CallAt,
    sessionId: string,
    { known, meter }: CallReads,
  ): Promise<WorkOfferOutcome> {
    const offers = this.ports.offers;
    const before = known.offered;
    if (offers === undefined || before === null) return "no_offers";
    const digest = await meter.part("sessions", () => known.sessionDigest(sessionId));
    if (digest === null) return "no_digest";
    // The turn knows its agent's own change, and is told of one to the record it is for beside its
    // rules (terminal-work-change.ts): their calls wait for the turn to end. That line names no
    // result under the record, so a call that brings one is offered (pli_7c7f2b7e).
    if (knownToCalledTurn(at.ledger, at.call)) return "own_change";
    const own = at.ledger.sessions.get(digest)?.itemId === at.call.itemId;
    if (own && !bringsNewResult(at.ledger, at.call.itemId)) return "own_record";
    try {
      const offered = await meter.part("offers", () => before.of(digest));
      if (offered.has(at.call)) return "kept";
      const made = await meter.part("texts", () => this.texts.of(at));
      if ("writing" in made) return "writing";
      const { itemId, revision } = at.call;
      const shown = made.shown.map((item) => ({ itemId: item.itemId, revision: item.revision }));
      const { text, ownerWords, brief } = made;
      const offeredAt = this.ports.now();
      const offer = { itemId, revision, text, ownerWords, brief, shown, offeredAt };
      return await meter.part("offers", () => offers.offer(digest, offer));
    } catch (error) {
      offers.failed(error);
      return "failed";
    }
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
