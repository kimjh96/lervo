import { type WorkLedger } from "./work-record.js";
import { linkedTo } from "./work-record-links.js";

/**
 * Whether waiting for `target` would make `from` wait for itself; the circle, or null. A result that
 * is not closed may be sent back, so a record with one still counts.
 */
export function workCircle(
  ledger: WorkLedger,
  from: string,
  target: string,
): readonly string[] | null {
  const path: string[] = [];
  const seen = new Set<string>();
  const visit = (itemId: string): boolean => {
    path.push(itemId);
    if (itemId === from) return true;
    const item = ledger.records.get(itemId);
    if (item !== undefined && !seen.has(itemId)) {
      seen.add(itemId);
      for (const next of linkedTo(ledger, item))
        if (next.state === "open" && visit(next.itemId)) return true;
    }
    path.pop();
    return false;
  };
  return visit(target) ? [from, ...path] : null;
}
