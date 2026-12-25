import { returnWork } from "../src/work-record-answers.js";
import {
  foldWorkLedger,
  EMPTY_WORK_LEDGER,
  OWNER,
  type WorkAgent,
  type WorkLedger,
} from "../src/work-record.js";
import { shownResults } from "../src/work-record-shown.js";
import type { WorkMove } from "../src/work-record-draft.js";
import { dropWork } from "../src/work-record-drop.js";
import { askWork, assignWork, finishWork, handWork } from "../src/work-record-moves.js";
import { ownerStopped, ownerWrote } from "../src/work-record-owner-acts.js";
import { endWorkTurn, retireParty, type WorkTurnEnd } from "../src/work-record-turns.js";
import { pendingWorkCalls, type WorkCall } from "../src/work-record-calls.js";

export const at = "2026-12-02T10:00:00.000Z";
export const agent = (name: string, workspaceId = "wsp_room"): WorkAgent => ({
  kind: "agent",
  agentId: `agt_${name}`,
  workspaceId,
});
export const [yuna, juno, orin, haru] = ["yuna", "juno", "orin", "haru"].map((name) =>
  agent(name),
) as [WorkAgent, WorkAgent, WorkAgent, WorkAgent];
export const id = (n: number): string => `pli_${n.toString(16).padStart(24, "0")}`;

/** A ledger that applies moves the way the store does: every event of a move, or none. */
export class Room {
  ledger: WorkLedger = EMPTY_WORK_LEDGER;
  private next = 1;
  private said = 0;

  apply(move: WorkMove): WorkMove {
    if (move.ok) this.ledger = foldWorkLedger(move.events, this.ledger);
    return move;
  }
  record(itemId: string) {
    return this.ledger.records.get(itemId)!;
  }
  allEnded(): boolean {
    return [...this.ledger.records.values()].every(({ state }) => state !== "open");
  }
  newId(): string {
    return id(this.next++);
  }
  owner(to: WorkAgent, startsTurn = true): string {
    const itemId = this.newId();
    const move = this.apply(
      ownerWrote(this.ledger, { agent: to, itemId, title: "Owner message", startsTurn, now: at }),
    );
    if (!move.ok) throw new Error(move.code);
    return move.itemId ?? itemId;
  }
  assign(
    by: WorkAgent,
    to: WorkAgent,
    turnItemId: string | null,
    title = "work",
    after: string[] = [],
  ) {
    const itemId = this.newId();
    return this.apply(
      assignWork(this.ledger, {
        itemId,
        by,
        to,
        parentId: turnItemId,
        title: `${title} ${itemId}`,
        doneWhen: "it is finished",
        after,
        now: at,
      }),
    );
  }
  reviewMove(by: WorkAgent, to: WorkAgent, turnItemId: string, reviews: string) {
    const itemId = this.newId();
    return this.apply(
      assignWork(this.ledger, {
        itemId,
        by,
        to,
        parentId: turnItemId,
        title: `review ${itemId}`,
        doneWhen: "a verdict",
        after: [],
        reviews,
        now: at,
      }),
    );
  }
  /** A review of `reviews`, as one result among the requester's. */
  review(by: WorkAgent, to: WorkAgent, turnItemId: string, reviews: string): string {
    const move = this.reviewMove(by, to, turnItemId, reviews);
    if (!move.ok) throw new Error(move.code);
    return move.itemId;
  }
  /** Takes the owner's answer in the turn the owner's message started. */
  answeredByOwner(by: WorkAgent, itemId: string, turnItemId: string) {
    return this.apply(returnWork(this.ledger, { itemId, by, turnItemId }));
  }
  /** A record that already has its result, as before it was made to wait. */
  reported(itemId: string) {
    const record = this.record(itemId);
    this.ledger = foldWorkLedger(
      [
        {
          type: "plan.work.changed",
          payload: {
            record: {
              ...record,
              revision: record.revision + 1,
              with: record.requester,
              result: { commit: null, branch: null, verdict: null, messageDigest: null },
            },
            cause: "done",
            by: record.worker,
          },
        },
      ],
      this.ledger,
    );
  }
  stop(party: WorkAgent) {
    return this.apply(ownerStopped(this.ledger, party));
  }
  assignExact(input: Omit<Parameters<typeof assignWork>[1], "itemId">) {
    return this.apply(assignWork(this.ledger, { itemId: this.newId(), ...input }));
  }
  hand(by: WorkAgent, itemId: string, to: WorkAgent) {
    return this.apply(handWork(this.ledger, { itemId, by, to }));
  }
  gone(party: WorkAgent, lead: WorkAgent) {
    return this.apply(retireParty(this.ledger, { party, lead }));
  }
  given(by: WorkAgent, to: WorkAgent, turnItemId: string | null, title?: string): string {
    const move = this.assign(by, to, turnItemId, title);
    if (!move.ok) throw new Error(move.code);
    return move.itemId!;
  }
  done(
    by: WorkAgent,
    itemId: string,
    commit: string | null = null,
    verdict: "approve" | "problem" | null = null,
    turnItemId: string | null = itemId,
  ) {
    return this.apply(
      finishWork(this.ledger, {
        itemId,
        by,
        turnItemId,
        result: { commit, branch: null, verdict, messageDigest: null },
        now: new Date(Date.parse(at) + (this.said += 1)).toISOString(),
      }),
    );
  }
  ask(by: WorkAgent, itemId: string, to?: WorkAgent | typeof OWNER) {
    return this.apply(askWork(this.ledger, { itemId, by, ...(to === undefined ? {} : { to }) }));
  }
  send(by: WorkAgent, itemId: string, commit: string | null = null) {
    return this.apply(returnWork(this.ledger, { itemId, by, commit }));
  }
  drop(by: WorkAgent, itemId: string, aside = false) {
    return this.apply(dropWork(this.ledger, { itemId, by, aside }));
  }
  end(by: WorkAgent, itemId: string, end: Partial<WorkTurnEnd> = {}) {
    return this.apply(
      endWorkTurn(this.ledger, {
        agent: by,
        itemId,
        shown: this.shown(itemId),
        ending: { kind: "normal" },
        changedFiles: false,
        ...end,
      }),
    );
  }
  shown(itemId: string) {
    return shownResults(this.ledger, this.record(itemId)).map(({ itemId: id, revision }) => ({
      itemId: id,
      revision,
    }));
  }
  pending(now = at): WorkCall[] {
    return pendingWorkCalls(this.ledger, now);
  }
  deliver({ itemId, revision }: Pick<WorkCall, "itemId" | "revision" | "agent">): void {
    this.ledger = foldWorkLedger(
      [{ type: "plan.work.called", payload: { itemId, revision } }],
      this.ledger,
    );
  }
  /** The calls that would start turns now, taken as delivered. */
  calls(now = at): string[] {
    const calls = this.pending(now);
    for (const call of calls) this.deliver(call);
    return calls.map((call) => `${call.agent.agentId.slice(4)}:${call.itemId}`);
  }
}
