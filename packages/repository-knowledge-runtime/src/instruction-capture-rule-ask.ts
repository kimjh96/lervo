// The governed provider call of a check the capture cycle makes on a rule it is about to store: the
// conflict check of a held rule (ADR-0782) and the same-words check (ADR-0975). Each is governed as
// the statement's cross-check is (ADR-0755): admitted in the cycle that assessed the turn, outside
// the share, so the statement settles with the check's answer.
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import {
  runGovernedCaptureCall,
  type InstructionCaptureContext,
} from "./instruction-capture-assessment.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

type GovernedCall = Parameters<typeof runGovernedCaptureCall>[0]["call"];

/** How one check's calls are named in the event log. */
export type CapturedRuleCheck = Pick<GovernedCall, "runPrefix" | "turnEventPrefix" | "stage"> & {
  /** Keeps the calls of two checks apart when they send the same request. */
  keyLabel: string;
};

export interface CapturedRuleAsk {
  ask: KnowledgeRuleScopeAsk;
  /** The tokens the answered calls used so far. */
  tokens(): number;
  /** Why the last deferred call could not run. */
  deferredReason(): string;
}

export function capturedRuleAsk(
  input: { context: InstructionCaptureContext; captureId: string; sourceRevision: string },
  { keyLabel, ...names }: CapturedRuleCheck,
): CapturedRuleAsk {
  let tokens = 0;
  let deferredReason = "knowledge_capacity_unavailable";
  return {
    tokens: () => tokens,
    deferredReason: () => deferredReason,
    ask: async ({ systemPrompt, request }) => {
      // One call per request: it holds every text the check compares, so its digest names them.
      const key = sha256(canonicalJson([input.captureId, request, keyLabel]));
      const call = await runGovernedCaptureCall({
        context: input.context,
        call: {
          captureId: `kcap_${key.slice(7, 31)}`,
          ...names,
          purpose: "owner_rule_cross_check",
        },
        systemPrompt,
        catalogEntries: [],
        sourceRevision: input.sourceRevision,
        request: async () => request,
      });
      if (call.status === "assessed") {
        tokens += call.usage?.totalTokens ?? 0;
        return { status: "answered", value: call.value };
      }
      if (call.status === "deferred") {
        deferredReason = call.reason;
        return { status: "deferred" };
      }
      return { status: "failed" };
    },
  };
}
