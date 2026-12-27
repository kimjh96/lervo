import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { LervoProjectError } from "@lervo/project";
import { fixture } from "./fixture.js";
import { discoverConvergenceBaseline } from "../src/baseline.js";
import { createConvergenceRuntimeHost } from "../src/host.js";

// Isolate assessment context selection from the separately tested structural prefix.
vi.mock("../src/lifecycle-prefix.js", () => ({
  prepareConvergenceLifecycle: async (_context: unknown, state: unknown) => ({ assess: state }),
}));
// Once the baseline is taken, the registry read can fail without changing any source byte.
const registryFailure = vi.hoisted(() => ({ current: null as Error | null }));
vi.mock("@lervo/project", async (load) => {
  const actual = await load<typeof import("@lervo/project")>();
  return {
    ...actual,
    loadDocumentRegistry: async (root: string) => {
      if (registryFailure.current) throw registryFailure.current;
      return actual.loadDocumentRegistry(root);
    },
  };
});
// The context failure precedes any provider call, so this host needs no installed provider CLI.
vi.mock("../src/background-provider.js", async (load) => ({
  ...(await load<typeof import("../src/background-provider.js")>()),
  admittedBackgroundContext: async <T>(context: T) => context,
}));
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  registryFailure.current = null;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** Runs the assessment over `source.ts`; `arrange` writes sources, `breakRegistry` fails the registry read. */
async function failedAssessment(
  arrange: (root: string) => Promise<void>,
  breakRegistry?: () => Error,
) {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(resolve(f.root, "source.ts"), "export const source = true;\n");
  await arrange(f.root);
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  baseline.assessmentPaths = ["source.ts"];
  registryFailure.current = breakRegistry?.() ?? null;
  const state: KnowledgeConvergenceInput = {
    schemaVersion: 1,
    obligationId: "kconv_context_failure",
    baseline,
    snapshotHash: baseline.sourceSnapshotHash,
    receipts: [],
    stageData: {},
  };
  const host = createConvergenceRuntimeHost({
    storage: f.storage,
    provider: "claude",
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => {},
    assertSourceCurrent: async () => {},
  });
  const failure = await host
    .runStage("assessment", state, () => {})
    .catch((error: unknown) => error);
  const hash = (failure as { dependencyHash: string }).dependencyHash;
  const proof = JSON.parse(
    Buffer.from(await f.artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`)).toString("utf8"),
  );
  return { failure, proof };
}

it("binds a failing instruction path in private stage evidence without putting it in the public code", async () => {
  const { failure, proof } = await failedAssessment((root) =>
    writeFile(resolve(root, "AGENTS.md"), "x".repeat(172_973)),
  );
  expect(failure).toMatchObject({
    code: "review_context_unavailable",
    documentPath: "AGENTS.md",
    dependencyHash: expect.stringMatching(/^sha256:/u),
  });
  expect(proof).toMatchObject({
    kind: "private_stage_failure",
    code: "review_context_unavailable",
    documentPath: "AGENTS.md",
  });
});

it("keeps the original cause in private evidence when the instruction set fails without naming a document", async () => {
  // The registry read fails on an I/O error it wraps, naming no document; the I/O error is the
  // original cause.
  const { failure, proof } = await failedAssessment(
    async () => {},
    () =>
      new LervoProjectError("document_layout_conflict", "The registry storage is ambiguous.", {
        cause: Object.assign(new Error("The registry could not be read."), { code: "EIO" }),
      }),
  );
  expect(failure).toMatchObject({ code: "review_context_unavailable" });
  expect(proof).toMatchObject({
    kind: "private_stage_failure",
    code: "review_context_unavailable",
    documentPath: null,
    originalCause: { code: "EIO", name: "Error", message: "The registry could not be read." },
  });
});
