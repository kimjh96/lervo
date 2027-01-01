// The waits agents handed Lervo that hold, as a surface shows them (ADR-0730, ADR-1105).
import { inOneOrder } from "@lervo/name-order-contract";

import { HELD_WAITS } from "./work-ledger-kept.js";
import type { HandedWaitKind, WorkAgent, WorkLedger } from "./work-record.js";
import { heldWait } from "./work-record-waits.js";

/** A wait an agent handed Lervo that holds: what it waits for, and the record it waits with. */
export interface HeldHandedWait {
  readonly itemId: string;
  readonly title: string;
  readonly agent: WorkAgent;
  readonly on: HandedWaitKind;
  readonly since: string;
  readonly until: string;
}

/** The waits agents handed Lervo that hold, the earliest deadline first, for a surface to show. */
export function heldHandedWaits(ledger: WorkLedger): HeldHandedWait[] {
  return ledger.waits
    .indexed(HELD_WAITS)
    .flatMap(([itemId]): HeldHandedWait[] => {
      const wait = heldWait(ledger, itemId);
      if (wait === null || wait.on === null) return [];
      const { agent, on, since, until } = wait;
      return [{ itemId, title: ledger.records.get(itemId)!.title, agent, on, since, until }];
    })
    .toSorted((left, right) => inOneOrder(left.until, right.until));
}
