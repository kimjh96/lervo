import {
  observeDocumentFreshnessFindings,
  type GivenUpFreshnessQuestion,
} from "@lervo/repository-knowledge";

import type { FreshnessGenerationContext } from "./freshness-generation.js";
import { knowledgeStoreViewBaseOf, knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import { isUpgradePreemption, observeUnlessUpgradeWaits } from "./upgrade-preemption.js";

/**
 * ADR-0832: the observation lints the whole repository, and its scans take hours in a large one, so a waiting upgrade
 * abandons it. It records nothing before its scans finish, and the abandonment rejects so the cycle yields. A pending
 * materialization transaction or unreadable policy answers undefined, deferring freshness to a later cycle.
 */
export async function observeFreshnessUnlessUpgradeWaits(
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
