// A host whose owner turned background knowledge upkeep off, for tests of something else.
import {
  adoptDefaultContinuityPolicy,
  defaultConvergenceContinuityPolicyPath,
  sealConvergenceContinuityPolicy,
  writeConvergenceContinuityPolicy,
} from "@lervo/repository-knowledge-runtime";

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
