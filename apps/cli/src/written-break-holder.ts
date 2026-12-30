// ADR-1123: which checkout's record holds a break an agent names. An agent answers from the folder
// it works in now, and the one the break was found in may be another, or removed since.
import {
  findWrittenRecord,
  readWrittenRecord,
  type WrittenBreak,
} from "@lervo/repository-knowledge-runtime";

import { checkoutReading, type WrittenCheckout } from "./written-checkout.js";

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
  const named = (item: WrittenBreak) => item.id === id;
  const own = await readWrittenRecord(evidenceRoot, executionRoot);
  const mine = own?.breaks.find(named);
  if (mine !== undefined) return at(mine, asked);
  const found = await findWrittenRecord(evidenceRoot, ({ breaks }) => breaks.some(named));
  const item = found.record?.breaks.find(named);
  if (found.record === null || item === undefined)
    return { held: null, unreadable: found.record === null ? found.unreadable : 0 };
  return at(item, { evidenceRoot, executionRoot: found.record.checkout });
}
