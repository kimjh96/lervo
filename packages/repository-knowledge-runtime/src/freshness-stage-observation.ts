import {
  observeDocumentFreshnessFindings,
  withProcessCostScope,
  type DocumentFreshnessCandidateV1,
  type GivenUpFreshnessQuestion,
} from "@lervo/repository-knowledge";

import { closeAnsweredFindings } from "./freshness-answered-findings.js";
import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { knowledgeStoreViewBaseOf, knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import type { ReservedFreshnessTurn } from "./freshness-reserved-turn.js";
import { isUpgradePreemption, observeUnlessUpgradeWaits } from "./upgrade-preemption.js";

/**
 * ADR-0832: the observation lints the whole repository, and its scans take hours in a large one, so a waiting upgrade
 * abandons it. It judges nothing before its scans finish and keeps only what it read of each file (ADR-1173), and the
 * abandonment rejects so the cycle yields. A pending
 * materialization transaction or unreadable policy answers undefined, deferring freshness to a later cycle.
 */
async function observeFreshnessUnlessUpgradeWaits(
  context: FreshnessGenerationContext,
  root: string,
  now: Date,
  givenUp: GivenUpFreshnessQuestion,
) {
  try {
    const assembledCommit = await knowledgeStoreViewBaseOf(root);
    // The agents' gates and `confirm` write the checkout's store, never the view's (ADR-1064).
    const agentCheckout = (await knowledgeStoreViewOf(root))?.checkoutRoot ?? null;
    return await observeUnlessUpgradeWaits(context, () =>
      observeDocumentFreshnessFindings({
        repositoryRoot: root,
        now,
        clock: () => context.now(),
        assembledCommit,
        agentCheckout,
        givenUp,
      }),
    );
  } catch (error) {
    if (isUpgradePreemption(error)) throw error;
    return undefined;
  }
}

/**
 * The findings that are still open, for the stage: what the repository raises now, without what a
 * candidate's own receipt answers (ADR-1148). Undefined when it could not be observed.
 */
export async function openFreshnessFindings(input: {
  context: FreshnessGenerationContext;
  now: Date;
  givenUp: GivenUpFreshnessQuestion;
  candidates: readonly DocumentFreshnessCandidateV1[];
  turn: ReservedFreshnessTurn;
}) {
  const { context, now, givenUp, candidates } = input;
  const { storage } = context;
  const root = storage.paths.repositoryRoot;
  const observation = await input.turn.observation(
    () =>
      withProcessCostScope("observe", () =>
        observeFreshnessUnlessUpgradeWaits(context, root, now, givenUp),
      ),
    candidates,
  );
  return observation?.status === "observed"
    ? closeAnsweredFindings({ storage, observation, candidates })
    : undefined;
}
