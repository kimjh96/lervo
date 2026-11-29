import { expect, it, vi } from "vitest";

/** ADR-0667: the owner suite again, with every obligation opened in the digest-referenced form. */
vi.mock("../src/knowledge-convergence-artifact.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  CONVERGENCE_DIGEST_REFERENCES_WRITABLE: true,
}));

await import("./knowledge-convergence-owner.test.js");

it("opens every obligation of this run in the referenced form", async () => {
  const knowledge = await import("../src/index.js");
  expect(knowledge.CONVERGENCE_DIGEST_REFERENCES_WRITABLE).toBe(true);
});
