import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  createRepositoryLayoutMigrationPlan,
  documentRouteClassificationStatePath,
  documentRouteClassificationViolationStatePath,
  loadDocumentRouteClassifications,
  loadDocumentRouteClassificationViolations,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import { classifyForegroundDocumentRoutes } from "../src/foreground-document-route-classification.js";
import { readSetAsidePrivateRecords } from "../src/private-record-set-aside.js";

const answer = vi.hoisted(() => ({
  mispaired: true,
  admitted: true,
  metered: true,
  refusal: null as string | null,
  calls: 0,
  released: 0,
}));
vi.mock("@lervo/repository-knowledge-compiler", async (load) => ({
  ...(await load<typeof import("@lervo/repository-knowledge-compiler")>()),
  createNoCapabilityProviderJsonRunner: async () => ({
    resolve: async () => null,
    resolveObserved: async (request: {
      untrustedSourceData: { documents: { document: string; path: string }[] };
    }) => {
      answer.calls++;
      const documents = request.untrustedSourceData.documents;
      return {
        value: {
          classifications: documents.map((document, index) => ({
            document: document.document,
            // A valid reference paired with another document's path breaks the contract.
            sourcePath: answer.mispaired
              ? documents[(index + 1) % documents.length]!.path
              : document.path,
            outcome: "uncertain",
            routeId: null,
            roleId: null,
            rationale: "No configured route clearly states this document's subject.",
          })),
        },
        usage: answer.metered ? { inputTokens: 1, outputTokens: 1, totalTokens: 2 } : null,
      };
    },
  }),
}));
vi.mock("../src/provider-admission.js", () => ({
  acquireKnowledgeProviderAdmission: async () => {
    if (answer.refusal !== null) throw new KnowledgeConvergenceRuntimeError(answer.refusal);
    return answer.admitted
      ? {
          observationHash: `sha256:${"a".repeat(64)}`,
          release: async () => {
            answer.released++;
          },
        }
      : null;
  },
  pauseKnowledgeProvider: async () => undefined,
}));

const roots: string[] = [];
afterEach(async () => {
  answer.mispaired = true;
  answer.admitted = true;
  answer.metered = true;
  answer.refusal = null;
  answer.calls = 0;
  answer.released = 0;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-foreground-route-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_foreground_route" }));
  await mkdir(resolve(root, "notes"), { recursive: true });
  await writeFile(resolve(root, "notes/a.md"), "# Purple zebra quorum\n\nNotes.\n");
  await writeFile(resolve(root, "notes/b.md"), "# Other\n\nMore notes.\n");
  const put = vi.fn(async () => ({ contentHash: `sha256:${"b".repeat(64)}` }));
  const storage = {
    paths: { repositoryRoot: root },
    artifacts: { put },
  } as unknown as ProjectStorage;
  return { root, storage, put };
}

it("counts a broken foreground answer as a violation and records no verdict (ADR-0604)", async () => {
  const { root, storage } = await repository();
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  expect(await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" })).toEqual({
    recorded: 0,
    providerAvailable: true,
  });
  expect([...(await loadDocumentRouteClassifications(root)).values()]).toEqual([]);
  expect(
    [...(await loadDocumentRouteClassificationViolations(root)).values()].map((item) => [
      item.path,
      item.count,
    ]),
  ).toEqual([
    ["notes/a.md", 1],
    ["notes/b.md", 1],
  ]);
  const after = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  expect(after.deferredDocuments.map((item) => item.resolution)).toEqual([
    "classification_invalid",
    "classification_invalid",
  ]);
  answer.mispaired = false;
  expect(
    await classifyForegroundDocumentRoutes({ storage, layout: after, provider: "codex" }),
  ).toEqual({ recorded: 2, providerAvailable: true });
  expect(answer.released).toBe(2);
});

it("records nothing from an answer whose usage is unknown", async () => {
  const { root, storage, put } = await repository();
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  answer.mispaired = false;
  answer.metered = false;
  expect(await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" })).toEqual({
    recorded: 0,
    providerAvailable: false,
  });
  expect(answer.calls).toBe(1);
  expect(answer.released).toBe(1);
  expect(put).not.toHaveBeenCalled();
  expect((await loadDocumentRouteClassifications(root)).size).toBe(0);
  // The same answer counts once its usage is known.
  answer.metered = true;
  expect(await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" })).toEqual({
    recorded: 2,
    providerAvailable: true,
  });
});

it.each(["knowledge_capacity_unavailable", "knowledge_provider_rejected"])(
  "says the provider is unavailable for the known admission failure %s",
  async (code) => {
    const { root, storage } = await repository();
    const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    answer.refusal = code;
    expect(await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" })).toEqual({
      recorded: 0,
      providerAvailable: false,
    });
    expect(answer.calls).toBe(0);
  },
);

it.each([documentRouteClassificationStatePath, documentRouteClassificationViolationStatePath])(
  "keeps %s aside whole before a batch, even when no provider answers (pli_da04f0ef)",
  async (state) => {
    const { root, storage } = await repository();
    const text = `{"schemaVersion": 1, "records": [{"paid": true}`;
    await mkdir(resolve(root, state, ".."), { recursive: true });
    await writeFile(resolve(root, state), text);
    const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    // A plan writes nothing, so it moves nothing either.
    expect(await readFile(resolve(root, state), "utf8")).toBe(text);
    answer.admitted = false;
    expect(await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" })).toEqual({
      recorded: 0,
      providerAvailable: false,
    });
    const kept = await readSetAsidePrivateRecords(root, new Date());
    expect(kept).toEqual([expect.objectContaining({ path: state, reason: "json" })]);
    answer.admitted = true;
    answer.mispaired = false;
    expect(
      await classifyForegroundDocumentRoutes({ storage, layout, provider: "codex" }),
    ).toMatchObject({ recorded: 2 });
    expect((await loadDocumentRouteClassifications(root)).size).toBe(2);
    // The next batch wrote its verdicts beside the kept file, not over it.
    expect(await readFile(resolve(root, kept[0]!.keptAt), "utf8")).toBe(text);
  },
);
