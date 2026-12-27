// ADR-1032: a failure a command writes by hand, outside `writeCommandError`, leads with its fixed
// code too. Each test makes one such line and compares it whole.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type * as ProjectStorage from "@lervo/project-storage";
import type * as RepositoryKnowledge from "@lervo/repository-knowledge";
import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as DoctorInspection from "../src/knowledge-convergence-doctor-inspection.js";
import { runDocumentSizeSplitStage } from "../src/document-size-split-stage.js";
import { runKnowledgeRules, runKnowledgeSkills } from "../src/knowledge-store-command.js";
import { runCli } from "../src/main.js";
import type * as LifecycleInspection from "../src/terminal-lifecycle-inspection.js";
import { rememberWork } from "../src/work-memory.js";
import {
  migrateRulesToStore,
  storeCommandIo,
  storeCommandRepository,
} from "./knowledge-store-command-fixture.js";

/** A plan that splits one document and keeps another whole, so both have something to say. */
const keptAndSplit = {
  status: "planned",
  unsplittable: [{ path: "docs/kept.md", byteCount: 9, reason: "no_heading" }],
  data: [],
  failed: [],
  deferred: [],
  unkeptReferences: [],
} as unknown as RepositoryKnowledge.DocumentSizeSplitPlan;

const faults = vi.hoisted(() => ({
  inspection: null as Error | null,
  doctor: null as Error | null,
  splitPlan: null as Error | null,
  splitCheck: null as Error | null,
  knowledgeStore: null as Error | null,
}));

vi.mock("../src/terminal-lifecycle-inspection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof LifecycleInspection>();
  return {
    ...actual,
    inspectTerminalLifecycle: async (
      ...args: Parameters<typeof actual.inspectTerminalLifecycle>
    ) => {
      if (faults.inspection !== null) throw faults.inspection;
      return actual.inspectTerminalLifecycle(...args);
    },
  };
});

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof RepositoryKnowledge>();
  return {
    ...actual,
    inspectConfiguredDocumentNormalization: async (
      ...args: Parameters<typeof actual.inspectConfiguredDocumentNormalization>
    ) =>
      faults.splitPlan === null && faults.splitCheck === null
        ? actual.inspectConfiguredDocumentNormalization(...args)
        : { oversizedDocuments: [{ path: "docs/a.md" }, { path: "docs/b.md" }] },
    createDocumentSizeSplitPlan: async (
      ...args: Parameters<typeof actual.createDocumentSizeSplitPlan>
    ) => {
      if (faults.splitPlan !== null) throw faults.splitPlan;
      if (faults.splitCheck !== null) return keptAndSplit;
      return actual.createDocumentSizeSplitPlan(...args);
    },
    verifyDocumentSizeSplitPlan: async (
      ...args: Parameters<typeof actual.verifyDocumentSizeSplitPlan>
    ) =>
      faults.splitCheck === null
        ? actual.verifyDocumentSizeSplitPlan(...args)
        : { agreed: false, rationale: faults.splitCheck.message },
  };
});

vi.mock("@lervo/project-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectStorage>();
  return {
    ...actual,
    openKnowledgeStoreStorage: async (
      ...args: Parameters<typeof actual.openKnowledgeStoreStorage>
    ) => {
      if (faults.knowledgeStore !== null) throw faults.knowledgeStore;
      return actual.openKnowledgeStoreStorage(...args);
    },
  };
});

vi.mock("../src/knowledge-convergence-doctor-inspection.js", async (importOriginal) => {
  const actual = await importOriginal<typeof DoctorInspection>();
  return {
    ...actual,
    inspectContinuityDoctor: async (...args: Parameters<typeof actual.inspectContinuityDoctor>) => {
      if (faults.doctor !== null) throw faults.doctor;
      return actual.inspectContinuityDoctor(...args);
    },
  };
});

const roots: string[] = [];
let root: string;
let stateDirectory: string;

beforeEach(async () => {
  stateDirectory = await mkdtemp(join(tmpdir(), "lervo-direct-failures-state-"));
  roots.push(stateDirectory);
  vi.stubEnv("LERVO_USER_STATE_DIRECTORY", stateDirectory);
  root = await storeCommandRepository(roots, "# A rule.\n\nA rule.\n");
});

afterEach(async () => {
  faults.inspection = null;
  faults.doctor = null;
  faults.splitPlan = null;
  faults.splitCheck = null;
  faults.knowledgeStore = null;
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("a name the knowledge store does not hold", () => {
  const cases = [
    {
      show: runKnowledgeRules,
      name: "rule_none",
      code: "knowledge_rule_missing",
      message: "No owner rule rule_none exists. List them with `lervo knowledge rules`.",
    },
    {
      show: runKnowledgeSkills,
      name: "no-skill",
      code: "knowledge_skill_missing",
      message:
        "The store has no learned skill named no-skill. List them with `lervo knowledge skills`.",
    },
  ];

  it.each(cases)("$code leads the line, without the usage", async (item) => {
    await migrateRulesToStore(root, new Map(), stateDirectory);
    const text = storeCommandIo(root);
    expect(await item.show(["show", item.name], text.value)).toBe(1);
    expect(text.stderr.join("")).toBe(`${item.code}: ${item.message}\n`);
    expect(text.stdout).toEqual([]);
  });

  it.each(cases)("$code is in the JSON envelope", async (item) => {
    await migrateRulesToStore(root, new Map(), stateDirectory);
    const json = storeCommandIo(root);
    expect(await item.show(["show", item.name, "--json"], json.value)).toBe(1);
    expect(JSON.parse(json.stdout.join(""))).toEqual({
      schemaVersion: 1,
      status: "failed",
      error: { code: item.code, message: item.message },
    });
    expect(json.stderr).toEqual([]);
  });
});

describe("lervo terminal status that cannot inspect", () => {
  it.each([
    [
      "the error's own code",
      new RepositoryKnowledgeError("source_bytes_changed", "private detail"),
      "source_bytes_changed: Terminal lifecycle inspection failed.\n",
    ],
    [
      "its public diagnostic",
      new RepositoryKnowledgeError("knowledge_compile_failed", "private detail", {
        code: "public_code",
        message: "Public words.",
      }),
      "public_code: Terminal lifecycle inspection failed. Public words.\n",
    ],
    [
      "the command's code",
      new Error("private detail"),
      "terminal_lifecycle_inspection_failed: Terminal lifecycle inspection failed. Run lervo migrate knowledge, then lervo knowledge lint, and retry status.\n",
    ],
  ])("leads with %s and keeps the private message out", async (_, fault, line) => {
    faults.inspection = fault;
    const run = storeCommandIo(root);
    expect(await runCli(["terminal", "status"], run.value)).toBe(1);
    expect(run.stderr.join("")).toBe(line);
  });
});

it("says what the continuity doctor could not do and keeps the private message out", async () => {
  faults.doctor = new Error("/private/source is gone");
  const run = storeCommandIo(root);
  expect(await runCli(["knowledge", "convergence", "doctor"], run.value)).toBe(1);
  expect(run.stderr.join("")).toBe(
    "knowledge_continuity_doctor_failed: Lervo could not inspect the repositories on this host.\n",
  );
});

it("names a split that could not be planned by its code first", async () => {
  faults.splitPlan = Object.assign(new Error("gone"), { code: "ENOENT" });
  const run = storeCommandIo(root);
  expect(
    await runDocumentSizeSplitStage({
      repositoryRoot: root,
      supplementalSources: [],
      json: false,
      io: run.value,
    }),
  ).toBeNull();
  expect(run.stderr.join("")).toBe(
    "ENOENT: large documents not split this run: docs/a.md, docs/b.md\n",
  );
});

it("names a split whose check disagreed by its code, before what stays whole", async () => {
  faults.splitCheck = new Error("docs/a.md changed.");
  const run = storeCommandIo(root);
  expect(
    await runDocumentSizeSplitStage({
      repositoryRoot: root,
      supplementalSources: [],
      json: false,
      io: run.value,
    }),
  ).toBeNull();
  const lines = run.stderr.join("").split("\n");
  expect(lines[0]).toBe(
    "document_split_check_failed: large documents not split this run: docs/a.md changed.",
  );
  expect(lines[1]).toBe("kept whole: docs/kept.md (9 bytes, no_heading)");
});

it("names a memory that was not kept by its reason first", async () => {
  faults.knowledgeStore = new Error("locked");
  const run = storeCommandIo(root);
  const input = {
    storage: { paths: { repositoryRoot: root } },
    repositoryRoot: root,
    io: run.value,
  };
  await rememberWork(input as unknown as Parameters<typeof rememberWork>[0]);
  expect(run.stderr.join("")).toBe(
    "knowledge_store_unavailable: Lervo kept no agent memory of this change.\n",
  );
});

describe("lervo --version", () => {
  it("answers an extra argument with the code, then the usage", async () => {
    const run = storeCommandIo(root);
    expect(await runCli(["--version", "extra"], run.value)).toBe(1);
    expect(run.stderr.join("")).toBe(
      "command_arguments_invalid: --version does not accept additional arguments.\nUsage:\n  lervo --version\n",
    );
  });

  it("leads with the code when the package names no version", async () => {
    vi.resetModules();
    vi.doMock("node:module", () => ({ createRequire: () => () => ({ version: "none" }) }));
    try {
      const { runVersionCommand } = await import("../src/version-command.js");
      const run = storeCommandIo(root);
      expect(runVersionCommand([], run.value)).toBe(1);
      expect(run.stderr.join("")).toBe(
        "cli_version_unavailable: Could not determine the Lervo CLI version.\n",
      );
    } finally {
      vi.doUnmock("node:module");
      vi.resetModules();
    }
  });
});
