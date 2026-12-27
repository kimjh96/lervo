// The words a call carries (ADR-0700): the words of the turn that made a change that calls
// (`callWords`), kept by that change, never by its agent. A call can wait while its agent is busy,
// and the agent that made the change says other things in later turns; kept by agent, a waiting
// answer went out with those instead of the answer (pli_51776478). The ledger holds no words; the room keeps them
// in memory for its calls, and hands each kept exchange to `persist`, which keeps it as host state
// so a compacted or new session sees what was said (ADR-0726 decision 1).
import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { saidWith } from "./work-move-words.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import type { TurnEndPart } from "./work-room-turn-end.js";
import type { StepTimes } from "./work-step-times.js";
import type { TurnEndStep } from "./work-turn-end-cost.js";

/** Calls wait for few busy agents at once; the oldest of more fall back to the transcript. */
export const MAXIMUM_KEPT_RECORDS = 256;
/** The changes of one record that wait for one call. */
const MAXIMUM_KEPT_CHANGES = 4;

interface Kept {
  /** The record's revision when the words were kept, at or after the change they went with. */
  readonly revision: number;
  readonly by: WorkAgent;
  readonly text: string;
}

export type KeptWords = Omit<Kept, "revision">;

/** Keeps a turn's words with the records it reached, outside the room's memory. */
export type PersistWords = (input: {
  readonly ledger: WorkLedger;
  readonly agent: WorkAgent;
  readonly itemIds: readonly string[];
  readonly text: string;
}) => Promise<void>;

export class TurnWords {
  private readonly kept = new Map<string, readonly Kept[]>();

  constructor(private readonly persist: PersistWords | null = null) {}

  /**
   * Saves a turn's end with `save`, and keeps its words with what the turn called: the records
   * its agent's own changes called since its last end, which the end clears, and the records the end
   * changed itself. A held part's names part read the first already. A change that came with its own
   * words is left out: its call may be out already, and the turn's last words would go with a later
   * call as if they were about it (pli_50ee5baf).
   */
  async saved<T extends { readonly changed: readonly string[] }>(
    ports: Pick<WorkRoomPorts, "ledger" | "reasons" | "wordsUnkept">,
    { root, agent }: { readonly root: string; readonly agent: WorkAgent },
    text: string | null,
    part: TurnEndPart,
    steps: StepTimes<TurnEndStep>,
    save: () => Promise<T>,
  ): Promise<T> {
    const reached =
      text === null || part === "held"
        ? []
        : ((await ports.ledger(root)).reached.get(partyKey(agent)) ?? []);
    const saved = await save();
    if (text !== null) {
      const unsaid = await steps.time("words", () =>
        Promise.all(
          reached.map(async ({ itemId, at }) =>
            saidWith((await ports.reasons?.(itemId)) ?? [], agent, at) ? [] : [itemId],
          ),
        ),
      );
      const itemIds = [...unsaid.flat(), ...saved.changed];
      const ledger = await ports.ledger(root);
      this.keep(ledger, agent, itemIds, text);
      // Never a turn end's failure: a miss leaves the calls their words in memory, and is told.
      const { persist } = this;
      if (persist !== null)
        await steps
          .time("words", () => persist({ ledger, agent, itemIds, text }))
          .catch((error: unknown) => ports.wordsUnkept?.(error));
    }
    return saved;
  }

  /**
   * Its words go with each of these records: the turn changed each, whoever changed it after, such
   * as the asker making it ready before the answering turn ended (Bora, #1074).
   */
  private keep(
    ledger: WorkLedger,
    agent: WorkAgent,
    itemIds: Iterable<string>,
    text: string,
  ): void {
    for (const itemId of new Set(itemIds)) {
      const record = ledger.records.get(itemId);
      if (record === undefined) continue;
      const called = ledger.called.get(itemId) ?? 0;
      const before = (this.kept.get(itemId) ?? []).filter(
        (kept) => kept.revision > called && !sameParty(kept.by, agent),
      );
      const kept = { revision: record.revision, by: agent, text };
      // Kept last is dropped last.
      this.kept.delete(itemId);
      this.kept.set(itemId, [...before, kept].slice(-MAXIMUM_KEPT_CHANGES));
    }
    for (const itemId of this.kept.keys()) {
      if (this.kept.size <= MAXIMUM_KEPT_RECORDS) break;
      this.kept.delete(itemId);
    }
  }

  /**
   * The words for the call to `to`: of the agent whose change came last, when that is another
   * agent, once they are kept at or after the change that calls; that turn may still be writing
   * them. When `to`'s own change or the owner's came last, such as the record turning ready, of the
   * newest change since the record's last call that another agent made. Null when none is kept.
   */
  of(ledger: WorkLedger, record: WorkRecord, to: WorkAgent): KeptWords | null {
    const called = ledger.called.get(record.itemId) ?? 0;
    const live = (this.kept.get(record.itemId) ?? []).filter(
      ({ revision, by }) => revision > called && !sameParty(by, to),
    );
    const last = ledger.causedBy.get(record.itemId);
    const kept =
      last?.kind === "agent" && !sameParty(last, to)
        ? live.findLast(
            ({ by, revision }) => sameParty(by, last) && revision >= record.callRevision,
          )
        : live.at(-1);
    return kept === undefined ? null : { by: kept.by, text: kept.text };
  }

  /**
   * The agents other than `to` whose turn changed the record and has not ended: the ledger lists
   * what their changes called until their turn ends. A call waits for their words. Each comes with
   * when its latest change of the record was written, so only a turn that ran then is waited for.
   */
  writers(
    ledger: WorkLedger,
    itemId: string,
    to: WorkAgent,
  ): { readonly writer: WorkAgent; readonly at: string }[] {
    const writers: { readonly writer: WorkAgent; readonly at: string }[] = [];
    for (const [key, reaches] of ledger.reached) {
      const [agentId, workspaceId] = key.split("\0");
      if (agentId === undefined || workspaceId === undefined) continue;
      const writer: WorkAgent = { kind: "agent", agentId, workspaceId };
      const times = reaches.filter((reach) => reach.itemId === itemId).map(({ at }) => at);
      if (sameParty(writer, to) || times.length === 0) continue;
      writers.push({ writer, at: times.reduce((latest, at) => (at > latest ? at : latest)) });
    }
    return writers;
  }
}
