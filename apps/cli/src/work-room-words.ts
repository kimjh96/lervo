// The words a call carries (ADR-0700): the last words of the turn that made a change that calls,
// kept by that change, never by its agent. A call can wait while its agent is busy, and the agent
// that made the change says other things in later turns; kept by agent, a waiting answer went out
// with those instead of the answer (pli_51776478). Kept in memory only: the ledger holds no words.
import {
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { WorkRoomPorts } from "./work-room-deliveries.js";
import type { TurnEndPart } from "./work-room-turn-end.js";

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

export class TurnWords {
  private readonly kept = new Map<string, readonly Kept[]>();

  /**
   * Saves a turn's end with `save`, and keeps its last words with what the turn called: the records
   * its agent's own changes called since its last end, which the end clears, and the records the end
   * changed itself. A held part's names part read the first already.
   */
  async saved<T extends { readonly changed: readonly string[] }>(
    ports: Pick<WorkRoomPorts, "ledger">,
    { root, agent }: { readonly root: string; readonly agent: WorkAgent },
    text: string | null,
    part: TurnEndPart,
    save: () => Promise<T>,
  ): Promise<T> {
    const reached =
      text === null || part === "held"
        ? []
        : ((await ports.ledger(root)).reached.get(partyKey(agent)) ?? []);
    const saved = await save();
    const itemIds = [...reached.map(({ itemId }) => itemId), ...saved.changed];
    if (text !== null) this.keep(await ports.ledger(root), agent, itemIds, text);
    return saved;
  }

  /** Its words go with each of these records whose last change was the agent's. */
  private keep(
    ledger: WorkLedger,
    agent: WorkAgent,
    itemIds: Iterable<string>,
    text: string,
  ): void {
    for (const itemId of new Set(itemIds)) {
      const record = ledger.records.get(itemId);
      const by = ledger.causedBy.get(itemId);
      if (record === undefined || by === undefined || !sameParty(by, agent)) continue;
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
   * The words of the newest change since the record's last call that another agent than `to` made,
   * and who wrote them. A change of `to`'s own or the owner's after it, such as the record turning
   * ready, does not hide them. Null when none is kept, or when the change that calls is another
   * agent's whose words are not kept yet: that turn may still be writing them.
   */
  of(ledger: WorkLedger, record: WorkRecord, to: WorkAgent): KeptWords | null {
    const called = ledger.called.get(record.itemId) ?? 0;
    const kept = (this.kept.get(record.itemId) ?? []).findLast(
      ({ revision, by }) => revision > called && !sameParty(by, to),
    );
    if (kept === undefined) return null;
    const last = ledger.causedBy.get(record.itemId);
    const unkept =
      kept.revision < record.callRevision && last?.kind === "agent" && !sameParty(last, to);
    return unkept ? null : { by: kept.by, text: kept.text };
  }
}
