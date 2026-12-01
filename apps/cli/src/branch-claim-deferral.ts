// When a branch claim cannot decide (Lervo ADE coordination, "Branch claims"): a call that writes
// a branch and no path goes ahead with a notice and a visible deferral in the claim log, and Lervo
// checks it afterwards. A call with paths, or one whose conversation Lervo could not find in time,
// is refused as unverified as before, since nothing could record what went ahead.
import type { HostedWriteIntent } from "@lervo/adapter-contract";

import { deferredBranchNotice } from "./branch-claim-message.js";
import type { ClaimDecision } from "./claim-contract.js";
import { unverifiedClaim } from "./claim-deferral.js";

/** How long before the claim's deadline a recheck of earlier calls stops, so the claim answers. */
const RECHECK_MARGIN_MS = 1000;

/** Whether the call claims anything: a path, an operand Lervo could not read, or a branch. */
export function claimsAnything(intent: HostedWriteIntent | null): intent is HostedWriteIntent {
  return (
    intent !== null &&
    (intent.targets.length !== 0 ||
      intent.detection === "undetected" ||
      (intent.branches?.length ?? 0) !== 0)
  );
}

/**
 * The answer for a claim that deferred with `code`: a branch-only call of a found conversation
 * goes ahead with a notice and names its branches for the claim log; anything else is refused as
 * unverified, naming `paths`.
 */
export function undecidedClaim(input: {
  readonly decided: Extract<ClaimDecision, { decision: "defer" }>;
  readonly intent: HostedWriteIntent;
  readonly conversationFound: boolean;
  readonly paths: readonly string[];
}): ClaimDecision {
  const { decided, intent } = input;
  const branches = intent.branches ?? [];
  const branchOnly =
    branches.length !== 0 && intent.targets.length === 0 && intent.detection !== "undetected";
  if (!branchOnly) return unverifiedClaim(decided.code, input.paths);
  if (!input.conversationFound)
    return unverifiedClaim(decided.code, [], "the branch this command writes is");
  return {
    decision: "defer",
    code: decided.code,
    notice: deferredBranchNotice(
      decided.code,
      branches.map((target) => target.operand),
    ),
    branches: decided.branches ?? branches.map((target) => ({ target, remote: null, name: null })),
  };
}

/** `decision` with `notice` added: after a refusal's message, or as an answer's notice. */
export function withNotice(decision: ClaimDecision, notice: string | null): ClaimDecision {
  if (notice === null) return decision;
  if (decision.decision === "deny")
    return { ...decision, message: `${decision.message}\n\n${notice}` };
  return {
    ...decision,
    notice: decision.notice === undefined ? notice : `${decision.notice}\n\n${notice}`,
  };
}

/**
 * The notice of a recheck of earlier calls, or null when it did not finish before `deadline`, on
 * the `performance.now()` clock, less a margin for the claim's own answer. A recheck that did not
 * finish marks nothing, so the next claim hook or `Stop` checks again.
 */
export async function boundedRecheck(
  recheck: (signal: AbortSignal) => Promise<string | null>,
  deadline: number,
): Promise<string | null> {
  const stopped = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    recheck(stopped.signal).catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(
        () => {
          stopped.abort();
          resolve(null);
        },
        Math.max(0, deadline - RECHECK_MARGIN_MS - performance.now()),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
