import { expect, it, vi } from "vitest";

/**
 * ADR-0667: the canonical and recovery suites again, with every obligation opened in the
 * digest-referenced form, so CI exercises both forms until the writer turns it on.
 */
vi.mock("../../repository-knowledge/src/knowledge-convergence-artifact.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  CONVERGENCE_DIGEST_REFERENCES_WRITABLE: true,
}));

await import("./workspace-recovery.test.js");
await import("./canonical-disposition-ledger.test.js");
await import("./canonical-rejection.test.js");
await import("./canonical-workset-convergence.test.js");
await import("./failure-recovery.test.js");
await import("./assignment-recovery.test.js");
await import("./worker.test.js");

it("opens every obligation of this run in the referenced form", async () => {
  const knowledge = await import("@lervo/repository-knowledge");
  expect(knowledge.CONVERGENCE_DIGEST_REFERENCES_WRITABLE).toBe(true);
});
