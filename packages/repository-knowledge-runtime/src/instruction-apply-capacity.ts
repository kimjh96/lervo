import { canonicalJson, providerSurfaceRoles, sha256 } from "@lervo/repository-knowledge";

import { canonicalDocumentLayout } from "./canonical-layout.js";
import type { InstructionApplyFailure } from "./instruction-apply-failures.js";

/** Failures that only a layout policy, routing, or document-count change can clear. */
const LAYOUT_CAPACITY_CODES: ReadonlySet<string> = new Set([
  "document_directory_file_capacity_exceeded",
  "document_directory_child_capacity_exceeded",
  "document_repository_capacity_exceeded",
]);

/**
 * Raise this when the layout evaluator or where generated rules are written changes, so every
 * parked candidate is retried once on upgrade instead of waiting out the hour.
 */
const PARKING_KEY_VERSION = 1;

/**
 * A parked candidate is still retried once an hour, the bound ADR-0595 sets for an unchanged
 * fingerprint, so an input the parking key misses delays a rule by at most this long.
 */
export const INSTRUCTION_CAPACITY_RETRY_MILLISECONDS = 60 * 60 * 1000;

export function layoutCapacityFailure(code: string): boolean {
  return LAYOUT_CAPACITY_CODES.has(code);
}

/**
 * #762: a full apply attempt re-reads the event store and rescans the repository, so eleven
 * candidates refused on capacity in `axli` cost about 20 seconds of CPU on every resident cycle.
 * The key is reused across parked candidates and evaluated again after any attempt, because an
 * attempt may write a rule and change the document counts the key covers (ADR-0683).
 */
export function instructionCapacityParking(root: string, now: () => Date) {
  let key: Promise<string> | undefined;
  const current = () =>
    (key ??= canonicalDocumentLayout(root).then(({ capacityHash }) =>
      sha256(
        canonicalJson({
          version: PARKING_KEY_VERSION,
          capacityHash,
          // The evaluator applies these roles, but the capacity hash leaves them out.
          surfaceRoles: providerSurfaceRoles(),
        }),
      ),
    ));
  return {
    current,
    /** An attempt may have written a rule, so the next use evaluates the layout again. */
    attempted() {
      key = undefined;
    },
    /** True while the layout that refused the candidate is unchanged and the hour has not passed. */
    async parked(previous: InstructionApplyFailure | undefined): Promise<boolean> {
      if (previous?.layoutCapacityKey === undefined || !layoutCapacityFailure(previous.code))
        return false;
      const age = now().getTime() - Date.parse(previous.lastFailedAt);
      if (!(age >= 0 && age < INSTRUCTION_CAPACITY_RETRY_MILLISECONDS)) return false;
      return previous.layoutCapacityKey === (await current());
    },
  };
}
