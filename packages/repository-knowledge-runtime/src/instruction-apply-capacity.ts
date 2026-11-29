import { canonicalDocumentLayout } from "./canonical-layout.js";
import type { InstructionApplyFailure } from "./instruction-apply-failures.js";

/** Failures that only a layout policy, routing, or document-count change can clear. */
const LAYOUT_CAPACITY_CODES: ReadonlySet<string> = new Set([
  "document_directory_file_capacity_exceeded",
  "document_directory_child_capacity_exceeded",
  "document_repository_capacity_exceeded",
]);

/**
 * A parked candidate is still retried once an hour, the bound ADR-0595 sets for an unchanged
 * fingerprint, so an input the capacity hash misses delays a rule by at most this long.
 */
export const INSTRUCTION_CAPACITY_RETRY_MILLISECONDS = 60 * 60 * 1000;

export function layoutCapacityFailure(code: string): boolean {
  return LAYOUT_CAPACITY_CODES.has(code);
}

/**
 * #762: a full apply attempt re-reads the event store and rescans the repository, so eleven
 * candidates refused on capacity in `axli` cost about 20 seconds of CPU on every resident cycle.
 * One apply pass evaluates the layout at most once, and only when a candidate needs its hash.
 */
export function instructionCapacityParking(root: string, now: () => Date) {
  let capacityHash: Promise<string> | undefined;
  const current = () =>
    (capacityHash ??= canonicalDocumentLayout(root).then((layout) => layout.capacityHash));
  return {
    current,
    /** True while the layout that refused the candidate is unchanged and the hour has not passed. */
    async parked(previous: InstructionApplyFailure | undefined): Promise<boolean> {
      if (previous?.layoutCapacityHash === undefined || !layoutCapacityFailure(previous.code))
        return false;
      const age = now().getTime() - Date.parse(previous.lastFailedAt);
      if (!(age >= 0 && age < INSTRUCTION_CAPACITY_RETRY_MILLISECONDS)) return false;
      return previous.layoutCapacityHash === (await current());
    },
  };
}
