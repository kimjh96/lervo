// Host states of background knowledge upkeep that a test starts from.
import { dirname } from "node:path";

import {
  adoptDefaultContinuityPolicy,
  defaultConvergenceContinuityPolicyPath,
  sealConvergenceContinuityPolicy,
  writeConvergenceContinuityPolicy,
} from "@lervo/repository-knowledge-runtime";

/** The host as a run leaves it that was cut right after it wrote the default policy. */
export async function cutHostUpkeepStart(startedIn: string): Promise<void> {
  const path = defaultConvergenceContinuityPolicyPath();
  if (path === null) throw new Error("This test has no host state directory.");
  await adoptDefaultContinuityPolicy({
    path,
    providers: ["claude"],
    startedIn,
    now: new Date(),
  });
}

/**
 * Revokes the host continuity policy of this test's `LERVO_USER_STATE_DIRECTORY`. `lervo init` then
 * starts nothing by itself (ADR-0939): the test selects the event schema it is about, and no
 * Knowledge Steward or default suite appears beside what it made. Call it before `lervo init`.
 */
export async function turnOffHostUpkeep(): Promise<void> {
  const path = defaultConvergenceContinuityPolicyPath();
  if (path === null) throw new Error("This test has no host state directory.");
  const reading = await adoptDefaultContinuityPolicy({
    path,
    providers: ["claude"],
    startedIn: dirname(path),
    now: new Date(),
  });
  if (reading.status !== "loaded") throw new Error("No policy to revoke.");
  const { policyId: _id, policyHash: _hash, ...body } = reading.policy;
  await writeConvergenceContinuityPolicy({
    path,
    policy: sealConvergenceContinuityPolicy({ ...body, state: "revoked" }),
    expectedPolicyHash: reading.policy.policyHash,
  });
}
