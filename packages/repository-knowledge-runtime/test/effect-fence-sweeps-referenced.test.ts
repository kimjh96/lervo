import { expect, it, vi } from "vitest";

/**
 * ADR-0667: both effect-fence sweeps again, with every obligation opened in the digest-referenced
 * form. A mock inside an imported suite does not apply here, so this file repeats the sweeps'
 * refusal recorder.
 */
vi.mock("../../repository-knowledge/src/knowledge-convergence-artifact.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  CONVERGENCE_DIGEST_REFERENCES_WRITABLE: true,
}));
vi.mock("../src/failure.js", async (load) =>
  (await import("./fence-refusal-recorder.js")).recordingFailureModule(
    await load<typeof import("../src/failure.js")>(),
  ),
);

await import("./effect-fence-exact-sweep.test.js");
await import("./effect-fence-decision-sweep.test.js");

it("opens every obligation of this run in the referenced form", async () => {
  const knowledge = await import("@lervo/repository-knowledge");
  expect(knowledge.CONVERGENCE_DIGEST_REFERENCES_WRITABLE).toBe(true);
});
