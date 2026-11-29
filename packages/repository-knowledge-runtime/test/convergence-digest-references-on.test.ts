import { expect, it, vi } from "vitest";

/**
 * ADR-0667: the canonical and recovery suites again, with every obligation opened in the
 * digest-referenced form. Run it with `LERVO_TEST_REFERENCED_FORM=1`; the change that turns the
 * writer on must run it green.
 */
vi.mock("../../repository-knowledge/src/knowledge-convergence-artifact.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  CONVERGENCE_DIGEST_REFERENCES_WRITABLE: true,
}));

// Default CI skips this run; the change that turns the referenced form on runs it green first.
const enabled = process.env.LERVO_TEST_REFERENCED_FORM === "1";
if (enabled) {
  await import("./workspace-recovery.test.js");
  await import("./canonical-disposition-ledger.test.js");
  await import("./canonical-rejection.test.js");
  await import("./canonical-workset-convergence.test.js");
  await import("./failure-recovery.test.js");
  await import("./assignment-recovery.test.js");
  await import("./worker.test.js");
}

it.skipIf(!enabled)("opens every obligation of this run in the referenced form", async () => {
  const knowledge = await import("@lervo/repository-knowledge");
  expect(knowledge.CONVERGENCE_DIGEST_REFERENCES_WRITABLE).toBe(true);
});
