import { rename, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  applyRepositoryLayoutMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  documentDerivations,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  measureProcessCost,
  repositoryLayoutItemBindings,
  scanCompleteConfiguredRepositoryKnowledge,
  scanConfiguredKeepingFiles,
  withRepositoryScansAbandonedBy,
} from "../src/index.js";
import { readRepositoryFile } from "../src/scanner-file-source.js";
import { scanRepositoryKnowledgeFingerprinted } from "../src/scanner.js";
import { later, removeRepositories, repository, write } from "./followed-scan-fixture.js";

vi.mock("../src/scanner.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner.js")>();
  return {
    ...original,
    scanRepositoryKnowledgeFingerprinted: vi.fn(original.scanRepositoryKnowledgeFingerprinted),
  };
});
vi.mock("../src/scanner-file-source.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/scanner-file-source.js")>();
  return { ...original, readRepositoryFile: vi.fn(original.readRepositoryFile) };
});

afterEach(removeRepositories);

const kept = documentDerivations();

/** What an inspection with the kept readings says, how often it scanned in full, and what it read. */
async function inspectKept(root: string, meanwhile = async () => undefined as unknown) {
  vi.mocked(readRepositoryFile).mockClear();
  const { value: answer, cost } = await measureProcessCost(async () => {
    const keptReadings = await scanConfiguredKeepingFiles(root);
    const { scan: preparedScan, documentFacts } = keptReadings;
    const normalization = await inspectConfiguredDocumentNormalization({
      ...{ repositoryRoot: root, preparedScan, documentFacts },
    });
    await meanwhile();
    const currency = await inspectRepositoryKnowledgeCurrency(root, {
      ...{ keptReadings, preparedNormalization: normalization, derivations: kept },
    });
    return { normalization, currency };
  });
  return {
    answer,
    fullScans: Object.keys(cost.scopes).filter((name) => name.split("/").at(-1) === "scan"),
    read: new Set(vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path)),
  };
}

/** The same questions, asked of a scan that reads every file. */
async function inspectWhole(root: string) {
  const { scan: preparedScan } = await scanCompleteConfiguredRepositoryKnowledge(root);
  const normalization = await inspectConfiguredDocumentNormalization({
    ...{ repositoryRoot: root, preparedScan },
  });
  const currency = await inspectRepositoryKnowledgeCurrency(root, { preparedScan });
  return { normalization, currency };
}

async function inspected(root: string) {
  const { answer, ...work } = await inspectKept(root);
  expect(answer).toEqual(await inspectWhole(root));
  return { ...work, reasons: answer.currency.reasons };
}

async function writeKnowledge(root: string): Promise<void> {
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  later();
}

/** Leaves the layout, the structural knowledge, and the bridge as their plans want them. */
async function settle(root: string): Promise<void> {
  await write(root, "README.md", "# Project\n");
  const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  await applyRepositoryLayoutMigrationPlan({
    plan: layout,
    itemBindings: repositoryLayoutItemBindings(layout),
    now: new Date(),
    recordApplied: () => undefined,
  });
  await writeKnowledge(root);
  const bridge = await createKnowledgeInstructionBridgePlan({
    ...{ repositoryRoot: root, provider: "claude" },
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  await writeKnowledge(root);
}

const edits: Array<[string, (root: string) => Promise<unknown>]> = [
  ["an edited source", (root) => write(root, "src/main.ts", "export const answer = 43;\n")],
  ["an edited document", (root) => write(root, "docs/guide.md", "# Guide\n\nShorter.\n")],
  ["an added document", (root) => write(root, "docs/specs/added.md", "# Added\n")],
  [
    "a renamed document",
    (root) => rename(resolve(root, "docs/specs/plan.md"), resolve(root, "docs/specs/moved.md")),
  ],
  ["a removed document", (root) => rm(resolve(root, "docs/specs/moved.md"))],
];

it(
  "answers as a whole reading does after each kind of edit, and follows it",
  { timeout: 60_000 },
  async () => {
    const root = await repository();
    await settle(root);
    // The documents of the fixture wait for their normalization, which no plan writes.
    expect((await inspected(root)).reasons).toEqual(["normalization_pending"]);
    for (const [name, edit] of edits) {
      await edit(root);
      later();
      const { fullScans, read, reasons } = await inspected(root);
      expect(reasons, name).toContain("knowledge_migration_pending");
      expect(fullScans, name).toEqual([]);
      // No plan asks for these texts, so an inspection that follows the edit leaves them closed.
      expect(
        [...read].filter((path) => path.startsWith("src/part-")),
        name,
      ).toEqual([]);
    }
  },
);

it("answers as a whole reading does while the bridge waits for its entrypoint, and after", async () => {
  const root = await repository();
  await rm(resolve(root, "AGENTS.md"));
  later();
  const missing = await inspected(root);
  expect(missing.reasons).toEqual(
    expect.arrayContaining(["knowledge_migration_pending", "instruction_bridge_pending"]),
  );
  await writeKnowledge(root);
  const written = await inspected(root);
  expect(written.reasons).not.toContain("knowledge_migration_pending");
  expect(written.reasons).toContain("instruction_bridge_pending");
});

it("names a change made between the scan and the end of the inspection", async () => {
  const root = await repository();
  const quiet = await inspectKept(root);
  expect(quiet.answer.currency.reasons).not.toContain("knowledge_snapshot_changed");
  const { answer } = await inspectKept(root, () => write(root, "docs/guide.md", "# Late\n"));
  expect(answer.currency.reasons).toContain("knowledge_snapshot_changed");
});

it("stops a followed scan once the run it is inside abandons its scans (ADR-0832)", async () => {
  const root = await repository();
  await scanConfiguredKeepingFiles(root);
  await write(root, "src/main.ts", "export const answer = 43;\n");
  later();
  const controller = new AbortController();
  const reason = new Error("abandoned");
  vi.mocked(scanRepositoryKnowledgeFingerprinted).mockClear();
  vi.mocked(readRepositoryFile).mockClear();
  vi.mocked(readRepositoryFile).mockImplementationOnce(async (...args) => {
    controller.abort(reason);
    const original = await vi.importActual<typeof import("../src/scanner-file-source.js")>(
      "../src/scanner-file-source.js",
    );
    return original.readRepositoryFile(...args);
  });
  await expect(
    withRepositoryScansAbandonedBy(controller.signal, () => scanConfiguredKeepingFiles(root)),
  ).rejects.toBe(reason);
  expect(vi.mocked(readRepositoryFile).mock.calls.map(([, source]) => source.path)).toEqual([
    "src/main.ts",
  ]);
  expect(scanRepositoryKnowledgeFingerprinted).not.toHaveBeenCalled();
});
