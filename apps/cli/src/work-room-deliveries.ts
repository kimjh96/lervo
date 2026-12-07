// The turns the work records ask for now (ADR-0700): one for each agent's conversation that is free,
// with the last words of the turn that made the change that calls, and the record as it is.
import {
  type BackedName,
  nextWaitEnd,
  partyKey,
  pendingWorkCalls,
  sameParty,
  shownResults,
  type WorkCall,
  type WorkLanded,
  type WorkLedger,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { JoinFailure } from "./room-join-failures.js";
import { approvedCommitsOf, type LandedReading } from "./work-landed.js";

import { crossedRelation, type CrossedRelation } from "./room-crossed-relation.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import type { Addressed } from "./room-turn.js";
import { deliveredTextDigest } from "./room-envelope.js";
import { callMessage, nameOf } from "./work-call-message.js";
import { workCallText } from "./work-call-text.js";
import { endHandedRunWaits, endWaitsRunOut, stopUnwaitedRunners } from "./work-room-waits.js";
import { closeLanded } from "./work-room-landing.js";
import {
  handedWaitDirectory,
  outputPath,
  type HandedRunFiles,
  type HandedRunReading,
} from "./work-wait-files.js";
import type { TurnWords } from "./work-room-words.js";
import { problemReasonsFor } from "./work-problem-reason.js";
import type { WorkExchange } from "./work-words-store.js";

export interface WorkRoomPorts {
  /** The repositories whose records this host serves. */
  roots(): Promise<readonly string[]>;
  /** What the runner of a run wait left (ADR-0730); its files by default. */
  handedRun?(root: string, itemId: string, since: string): Promise<HandedRunReading>;
  /** The run waits whose files this host keeps; its files by default. */
  handedRuns?(root: string): Promise<readonly HandedRunFiles[]>;
  /** Asks the runner of a wait nobody waits for to end its program; true when it was asked. */
  stopRunner?(root: string, files: HandedRunFiles): Promise<boolean>;
  ledger(root: string): Promise<WorkLedger>;
  /** The records of a repository could not be read; the owner's list says so. */
  unreadable(root: string, error: unknown): void;
  /** Decides a move from the latest records and writes all of it, or none. */
  move(
    root: string,
    decide: (ledger: WorkLedger) => WorkMove,
    providerSessionDigest?: string | null,
  ): Promise<WorkMove>;
  /** What the core knows of a conversation, or null when it cannot be loaded. */
  contextOf(workspaceId: string): Promise<RoomContext | null>;
  /** What a conversation an agent started opens with, while its session has not opened. */
  opening(workspaceId: string, agentId: string): Promise<string | null>;
  /** Whether a turn of the session runs. */
  runs(sessionId: string): boolean;
  /** Whether the session's agent made a commit of its own that changes files in this turn. */
  changedFiles(sessionId: string, sinceMs: number): Promise<boolean>;
  /** Of each merge commit among these, the commits it lands, as the repository's Git says. */
  /** What `commits` land, rebased copies of the `approved` commits included. */
  landed(
    root: string,
    commits: readonly (string | null)[],
    approved?: readonly (string | null)[],
  ): Promise<LandedReading>;
  /**
   * Which commits the default branch holds (ADR-0737); absent where nothing reads Git, so no result
   * has the landing wait and none closes by landing.
   */
  onMain?(root: string, commits: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The last message of the session's agent, from its transcript: the words of the turn that ran at
   * `since`, with the earlier messages `named` accepts, or of its last turn when `since` is null.
   */
  lastMessage(sessionId: string, since: string | null, named: Addressed): Promise<string | null>;
  /**
   * The words kept with a record, among them each `done --problem` reason (pli_58e7f215); absent
   * where nothing keeps words, so a call carries no reason.
   */
  reasons?(itemId: string): Promise<readonly WorkExchange[]>;
  /**
   * What a saved turn's end said of its names: the backed ones with their records; the rest it named
   * are unbacked. Not told of a turn that named no other agent, or whose end was not saved.
   */
  mentioned(sessionId: string, backed: readonly BackedName[]): void;
  /**
   * The records a saved turn's end named as its next steps, empty for `none` (ADR-0731). Not told
   * of a turn that named none, so the surface shows nothing for it.
   */
  nextNamed?(sessionId: string, next: readonly string[]): void;
  /**
   * A held turn end judged before a call went out could not be saved: its session shows that the
   * end was not recorded, as an end the link could not save does (pli_76a1a262), and the error is
   * logged (pli_6e2c6336).
   */
  unrecorded(sessionId: string, error: unknown): void;
  newItemId(): string;
  /** The digest that names a session in the records, by its own provider; null when unknown. */
  sessionDigest(sessionId: string): Promise<string | null>;
  /**
   * Why the core last refused to start the agent's session in the conversation, while recent and
   * when it refused with `code`, the code the delivery failed with.
   */
  joinFailure(workspaceId: string, agentId: string, code: string): JoinFailure | null;
  now(): string;
}

/**
 * The agent whose words a delivered turn carries, as this core named it when it made the turn, and
 * the digest of the turn's text (pli_79b5ffe8). Never read from the text: a session names itself.
 */
export interface DeliverySender {
  readonly fromAgentId: string;
  readonly textDigest: string;
  /**
   * For words from another conversation, how that conversation relates to the receiving one, from
   * their sub-conversation links when this core made the turn (ADR-0763). Not recorded with the call.
   */
  readonly relation?: CrossedRelation;
}

/** Turns whose sender this process keeps; the oldest drop past it. */
const SENDERS_KEPT = 256;

const DELIVERY = /^wrk_([a-f0-9]{24})_([1-9][0-9]{0,8})$/u;

/** The same turn has the same ID in every process and after every restart. */
export function deliveryIdOf({ itemId, revision }: Pick<WorkCall, "itemId" | "revision">): string {
  return `wrk_${itemId.slice("pli_".length)}_${revision}`;
}

export function callOf(deliveryId: string): Pick<WorkCall, "itemId" | "revision"> | null {
  const match = DELIVERY.exec(deliveryId);
  return match === null ? null : { itemId: `pli_${match[1]!}`, revision: Number(match[2]) };
}

/** The commits the results among these records name. */
export const resultCommits = (records: readonly WorkRecord[]): (string | null)[] =>
  records.map(({ result }) => result?.commit ?? null);

/** What the merge commits of these records' results landed, as the repository's Git says. */
export async function landedOf(
  ports: Pick<WorkRoomPorts, "ledger" | "landed">,
  root: string,
  itemIds: readonly string[],
): Promise<WorkLanded> {
  if (itemIds.length === 0) return new Map();
  const ledger = await ports.ledger(root);
  const commits = resultCommits(itemIds.flatMap((itemId) => ledger.records.get(itemId) ?? []));
  return (await ports.landed(root, commits, approvedCommitsOf(ledger, itemIds))).landed;
}

/**
 * For each delivered turn read back from a transcript, the agent whose words it carried, as the
 * record of its call names it; null where no record does, or for no text (pli_79b5ffe8).
 */
export async function recordedSenders(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable">,
  texts: readonly (string | null)[],
): Promise<(string | null)[]> {
  const found: (string | null)[] = texts.map(() => null);
  const digests = texts.map((text) => (text === null ? null : deliveredTextDigest(text)));
  if (digests.every((digest) => digest === null)) return found;
  for await (const [, ledger] of readable(ports))
    digests.forEach((digest, at) => {
      if (digest !== null) found[at] ??= ledger.deliveredFrom.get(digest) ?? null;
    });
  return found;
}

/** Each repository's records. One that cannot be read is reported and stops no other. */
export async function* readable(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable">,
  skipped: ReadonlySet<string> = new Set(),
): AsyncGenerator<readonly [root: string, ledger: WorkLedger]> {
  for (const root of await ports.roots()) {
    if (skipped.has(root)) continue;
    let ledger: WorkLedger;
    try {
      ledger = await ports.ledger(root);
    } catch (error) {
      ports.unreadable(root, error);
      continue;
    }
    yield [root, ledger];
  }
}

/** Every session of the agent in the conversation, the one prepared last at the end. */
function sessionsOf(context: RoomContext, agentId: string): readonly string[] {
  const all = context.agentSessions?.get(agentId) ?? [];
  const last = context.sessions.get(agentId);
  return last === undefined ? all : [...all.filter((id) => id !== last), last];
}

/** Of `sessions`, the one whose turn the records hold last. */
export async function lastWorked(
  ports: Pick<WorkRoomPorts, "sessionDigest">,
  ledger: WorkLedger,
  sessions: readonly string[],
): Promise<string | null> {
  const order = [...ledger.sessions.keys()];
  let last: { readonly sessionId: string; readonly at: number } | null = null;
  for (const sessionId of sessions) {
    const at = order.indexOf((await ports.sessionDigest(sessionId)) ?? "");
    if (at >= 0 && at > (last?.at ?? -1)) last = { sessionId, at };
  }
  return last?.sessionId ?? null;
}

/**
 * The next time records move by themselves: the earliest reset time of a usage limit that holds an
 * agent and is still to come, or the deadline of a wait on a pull request's checks.
 */
export async function nextRecordTime(
  ports: Pick<WorkRoomPorts, "roots" | "ledger" | "unreadable" | "now">,
): Promise<string | null> {
  const times: string[] = [];
  for await (const [, ledger] of readable(ports)) {
    for (const { reason, until } of ledger.holds.values())
      if (reason === "limited" && until !== null && until > ports.now()) times.push(until);
    // One that passed was run out by the last look; a write that failed waits for the next.
    const wait = nextWaitEnd(ledger);
    if (wait !== null && wait > ports.now()) times.push(wait);
  }
  return times.toSorted()[0] ?? null;
}

/** Where the program of the record's run wait wrote, for the call its end makes (ADR-0730). */
function runWaitOutput(root: string, ledger: WorkLedger, itemId: string): string | null {
  const wait = ledger.waits.get(itemId);
  return wait?.on === "run" ? outputPath(handedWaitDirectory(root, itemId, wait.since)) : null;
}

export class WorkDeliveries {
  /** By delivery: the sender of each turn this process made, the latest {@link SENDERS_KEPT}. */
  private readonly senders = new Map<string, DeliverySender>();

  constructor(
    private readonly ports: WorkRoomPorts,
    /** The last words of the turns that made changes, as this process heard them end. */
    private readonly words: Pick<TurnWords, "of" | "writers">,
    /** Whether a session's ended turn still waits for what it started, and holds its calls back. */
    private readonly waits: (sessionId: string, ledger: WorkLedger) => boolean,
  ) {}

  /**
   * Every call that may go out now, one for each agent's conversation, once waits ran out; none of
   * the repositories `held`, whose turns cut off before are not settled yet.
   */
  async due(held: ReadonlySet<string> = new Set()): Promise<RoomDelivery[]> {
    const made: RoomDelivery[] = [];
    for await (const [root, read] of readable(this.ports, held)) {
      let ledger = await endHandedRunWaits(
        this.ports,
        root,
        await endWaitsRunOut(this.ports, root, read),
      );
      await stopUnwaitedRunners(this.ports, root, ledger);
      ledger = await closeLanded(this.ports, root, ledger);
      const taken = new Set<string>();
      for (const call of pendingWorkCalls(ledger, this.ports.now())) {
        const key = partyKey(call.agent);
        if (taken.has(key)) continue;
        const turn = await this.deliveryOf(root, ledger, call);
        if (turn === null) continue;
        taken.add(key);
        made.push(turn);
      }
    }
    return made;
  }

  private async deliveryOf(
    root: string,
    ledger: WorkLedger,
    call: WorkCall,
  ): Promise<RoomDelivery | null> {
    const context = await this.ports.contextOf(call.agent.workspaceId);
    if (context === null) return null;
    const { agentId, workspaceId } = call.agent;
    const opening = await this.ports.opening(workspaceId, agentId);
    const sessions = opening === null ? sessionsOf(context, agentId) : [];
    if (sessions.some((id) => this.ports.runs(id) || this.waits(id, ledger))) return null;
    const last = await lastWorked(this.ports, ledger, sessions);
    const sessionId = last ?? sessions.at(-1) ?? null;
    const record = ledger.records.get(call.itemId)!;
    const kept = this.words.of(ledger, record, call.agent);
    const by = kept?.by ?? ledger.causedBy.get(call.itemId);
    const causing = by === undefined ? null : await this.sessionOf(by);
    // The turn that made the call is still writing; its last message goes with it. Once kept, its
    // words do not wait for the agent's later turns (pli_51776478).
    const writing = causing !== null && !sessions.includes(causing) && this.ports.runs(causing);
    if (kept === null && writing) return null;
    // Another agent's turn that changed the record still runs: its words go with the call, also
    // when a change of the called agent's own came after it (Bora, #1074).
    for (const writer of this.words.writers(ledger, call.itemId, call.agent)) {
      const at = await this.sessionOf(writer);
      if (at !== null && !sessions.includes(at) && this.ports.runs(at)) return null;
    }
    const shown = shownResults(ledger, record);
    const since = ledger.changedAt.get(call.itemId) ?? null;
    const deliveryId = deliveryIdOf(call);
    const called = ledger.called.get(call.itemId) ?? 0;
    const reasons = problemReasonsFor(
      (await this.ports.reasons?.(call.itemId)) ?? [],
      called,
      call.agent,
    );
    const message = await callMessage(
      (id) => this.ports.contextOf(id),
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
      waitOutput: runWaitOutput(root, ledger, call.itemId),
    });
    // As `callMessage` names it: a change of the owner or of the called agent is Lervo's own word.
    const sender = by?.kind === "agent" && !sameParty(by, call.agent) ? by.agentId : null;
    const relation =
      message.source === undefined
        ? undefined
        : crossedRelation(
            context,
            (await this.ports.contextOf(message.source)) ?? { workspaceId: message.source },
          );
    this.keepSender(deliveryId, sender, text, relation);
    return { deliveryId, workspaceId, agentId, sessionId, text };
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
    const kept = this.senderOf(deliveryIdOf(call));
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
    return this.senders.get(deliveryId) ?? null;
  }

  private keepSender(
    deliveryId: string,
    fromAgentId: string | null,
    text: string,
    relation: CrossedRelation | undefined,
  ): void {
    this.senders.delete(deliveryId);
    if (fromAgentId === null) return;
    const textDigest = deliveredTextDigest(text);
    this.senders.set(
      deliveryId,
      relation === undefined ? { fromAgentId, textDigest } : { fromAgentId, textDigest, relation },
    );
    if (this.senders.size > SENDERS_KEPT) this.senders.delete(this.senders.keys().next().value!);
  }

  private async sessionOf(party: WorkParty): Promise<string | null> {
    if (party.kind !== "agent") return null;
    const context = await this.ports.contextOf(party.workspaceId);
    return context?.sessions.get(party.agentId) ?? null;
  }
}
