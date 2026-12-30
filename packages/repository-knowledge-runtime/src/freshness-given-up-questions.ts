import type {
  DocumentFreshnessPolicy,
  GivenUpFreshnessQuestion,
} from "@lervo/repository-knowledge";

import { freshnessRecoveryKey } from "./freshness-finding-work.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

/**
 * ADR-1125: what the kept recoveries say of a question the observation is about to raise. One read
 * without whole evidence is given up when no page is left, whatever kept it from being whole: when
 * a smaller question stands in its place, nothing is lost by not reading it a second time, and the
 * last one left is still tried twice (ADR-0721). `passed` collects the keys of the given-up ones.
 */
export function givenUpFreshnessQuestions(
  state: Pick<FreshnessCycleState, "evidenceRecovery">,
  policy: DocumentFreshnessPolicy,
): { givenUp: GivenUpFreshnessQuestion; passed: ReadonlySet<string> } {
  const passed = new Set<string>();
  const givenUp: GivenUpFreshnessQuestion = (finding) => {
    const key = freshnessRecoveryKey({ finding }, policy);
    const recovery = state.evidenceRecovery?.[key];
    if (recovery === undefined || recovery.nextCursor !== null) return null;
    passed.add(key);
    return (recovery.gaps ?? []).flatMap(({ path }) => (path === null ? [] : [path]));
  };
  return { givenUp, passed };
}
