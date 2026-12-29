// ADR-1123: which checkout's record holds a break an agent names. An agent answers from the folder
// it works in now, and the one the break was found in may be another, or removed since.
import {
  readWrittenRecord,
  readWrittenRecords,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import { checkoutReading, type WrittenCheckout } from "./written-checkout.js";

/** The start of time, for a read of every record. */
const EVER = new Date(0);

export interface HeldBreak {
  readonly item: WrittenBreak;
  /** The checkout whose record holds it. */
  readonly checkout: WrittenCheckout;
  /** Where that checkout's files and Git are read. */
  readonly root: string;
}

/** The break, or how many records could not be read, one of which may hold it. */
export type BreakLook = { held: HeldBreak } | { held: null; unreadable: number };

/** Looks for the break `id` in the record of `asked` first, then in those of the other checkouts. */
export async function heldBreak(asked: WrittenCheckout, id: string): Promise<BreakLook> {
  const { evidenceRoot, executionRoot } = asked;
  const at = async (item: WrittenBreak, checkout: WrittenCheckout): Promise<BreakLook> => ({
    held: { item, checkout, root: (await checkoutReading(checkout)).root },
  });
  const own = await readWrittenRecord(evidenceRoot, executionRoot);
  const mine = own?.breaks.find((item) => item.id === id);
  if (mine !== undefined) return at(mine, asked);
  const { records, unreadable } = await readWrittenRecords(evidenceRoot, EVER);
  for (const { checkout, breaks } of records) {
    const item = breaks.find((each) => each.id === id);
    if (item !== undefined) return at(item, { evidenceRoot, executionRoot: checkout });
  }
  return { held: null, unreadable };
}
