import {
  canonicalHash,
  contentId,
  identifySearchQuery,
  SearchEvaluationEngineRegistry,
  type SearchSourceInput,
} from "@lervo/search";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runLocalOperationalSearch } from "../src/index.js";

// Three registered documents; each read is counted and may run a step the test sets.
const reads = vi.hoisted(() => ({
  paths: [] as string[],
  after: undefined as (() => void) | undefined,
}));
vi.mock("@lervo/project", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/project")>()),
  loadDocumentRegistry: async () => ({
    schemaVersion: 1,
    documents: Object.fromEntries(
      ["alpha", "beta", "gamma"].map((name) => [
        `doc_${name}`,
        {
          path: `docs/${name}.md`,
          kind: "specification",
          responsibleParty: { kind: "repository" },
          connectedPaths: [],
        },
      ]),
    ),
  }),
}));
vi.mock("@lervo/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lervo/context")>()),
  readRepositoryFile: async (_root: string, path: string) => {
    reads.paths.push(path);
    reads.after?.();
    return new TextEncoder().encode(`# ${path}\n\nOperational search abort.\n`);
  },
}));

afterEach(() => {
  reads.paths = [];
  reads.after = undefined;
});

const engine = { id: "lexical", version: 2 } as const;
const adapterBuildId = contentId("sebuild", { adapter: "operational-abort-fixture" });
const productDefault = {
  qualificationId: `spqual_${"b".repeat(24)}`,
  candidateId: "lexical-v2",
  engine,
  adapterBuildId,
};

function registryOf(steps: {
  built: SearchSourceInput[][];
  searches: number;
  onBuild?: () => void;
}) {
  return new SearchEvaluationEngineRegistry([
    {
      candidateId: "lexical-v2",
      engine: {
        engine,
        adapterBuildId,
        async buildIndex(corpus: SearchSourceInput[]) {
          steps.built.push(corpus);
          steps.onBuild?.();
          const indexId = contentId("sidx", { engine, corpus: [] });
          return {
            engine,
            indexId,
            search(query: string, limit: number) {
              steps.searches += 1;
              return {
                schemaVersion: 1 as const,
                engine,
                indexId,
                ...identifySearchQuery(query),
                requestedLimit: limit,
                hits: [],
                resultSetHash: canonicalHash([]),
              };
            },
          };
        },
      },
    },
  ]);
}

const base = {
  repositoryRoot: "/repository",
  projectId: "prj_operational_abort",
  query: "abort",
  limit: 5,
};

describe("operational search under an aborting signal", () => {
  it("reads every registered document when the signal stays open", async () => {
    const steps = { built: [] as SearchSourceInput[][], searches: 0 };
    await runLocalOperationalSearch({
      ...base,
      registry: registryOf(steps),
      productDefault,
      signal: new AbortController().signal,
    });
    expect(reads.paths).toEqual(["docs/alpha.md", "docs/beta.md", "docs/gamma.md"]);
    expect(steps.built).toHaveLength(1);
    expect(steps.searches).toBe(1);
  });

  it("reads no further document and builds no index once the signal aborts mid-corpus", async () => {
    const controller = new AbortController();
    const reason = new Error("deadline passed");
    reads.after = () => controller.abort(reason);
    const steps = { built: [] as SearchSourceInput[][], searches: 0 };
    await expect(
      runLocalOperationalSearch({
        ...base,
        registry: registryOf(steps),
        productDefault,
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(reads.paths).toEqual(["docs/alpha.md"]);
    expect(steps.built).toEqual([]);
    expect(steps.searches).toBe(0);
  });

  it("stops the built-in lexical engine's corpus read the same way", async () => {
    const controller = new AbortController();
    const reason = new Error("caller left");
    reads.after = () => controller.abort(reason);
    await expect(
      runLocalOperationalSearch({
        ...base,
        registry: registryOf({ built: [], searches: 0 }),
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(reads.paths).toEqual(["docs/alpha.md"]);
  });

  it("does not search an index built after the signal aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("deadline passed");
    const steps = {
      built: [] as SearchSourceInput[][],
      searches: 0,
      onBuild: () => controller.abort(reason),
    };
    await expect(
      runLocalOperationalSearch({
        ...base,
        registry: registryOf(steps),
        productDefault,
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(steps.built).toHaveLength(1);
    expect(steps.searches).toBe(0);
  });
});
