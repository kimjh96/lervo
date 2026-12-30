import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  applyEventWriterActivationPlan,
  applyInitPlan,
  createInitPlan,
  planEventWriterActivation,
} from "@lervo/project";
import { createEventReaderCapabilities } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";

import { prepareTerminalInstructionPreamble } from "../src/terminal-instruction-context.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function repositoryWithRules(rules: Record<string, string>) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-terminal-instructions-"));
  roots.push(root);
  await writeFile(resolve(root, "README.md"), "# Fixture\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_terminalrules" }));
  await mkdir(resolve(root, "docs/instructions/generated"), { recursive: true });
  for (const [id, body] of Object.entries(rules))
    await writeFile(resolve(root, `docs/instructions/generated/rule_${id.repeat(24)}.md`), body);
  return root;
}

const rules = {
  a: `# Keep hosts aligned\n\n${"Coordinate every host instead of restricting one. ".repeat(6)}\n`,
  b: `# Maintain knowledge automatically\n\n${"New projects receive maintenance on every host. ".repeat(6)}\n`,
  c: "# Use Korean for owner-facing responses.\n\nRespond to the owner in Korean.\n",
};

it("leaves owner rules to knowledge delivery and reports that the prompt prepared none (ADR-0687)", async () => {
  const root = await repositoryWithRules(rules);
  const prepared = await prepareTerminalInstructionPreamble({
    root,
    preamble: "Lervo compact terminal context.",
    maximumBytes: 4096,
    prompt: "status",
    turnLines: [
      { kind: "pointer", text: "Find pointer one." },
      { kind: "pointer", text: "Find pointer two." },
    ],
    sourceSnapshotId: "ksnap_fixture",
  });
  expect(prepared.report.preparedCount).toBe(0);
  expect(prepared.report.status).not.toBe("complete");
  for (const text of ["Respond to the owner in Korean.", "Keep hosts aligned", "omitted for space"])
    expect(prepared.preamble).not.toContain(text);
  expect(prepared.shownLines).toHaveLength(2);
  expect(prepared.preamble).toBe(
    "Lervo compact terminal context.\n\nFind pointer one.\nFind pointer two.",
  );
});

it("adds a turn's lines whole, only while they fit, and says what it left out (pli_8abcee9f)", async () => {
  const root = await repositoryWithRules(rules);
  const prepared = await prepareTerminalInstructionPreamble({
    root,
    preamble: `Lervo compact terminal context.\n${"Declare the turn last. ".repeat(160)}`,
    maximumBytes: 4096,
    prompt: "status",
    turnLines: [
      { kind: "summary", text: "x".repeat(200) },
      { kind: "work", text: "y".repeat(200) },
    ],
    sourceSnapshotId: "ksnap_fixture",
  });
  expect(prepared.shownLines).toHaveLength(1);
  expect(prepared.preamble).toContain("`lervo work list`");
  expect(Buffer.byteLength(prepared.preamble)).toBeLessThanOrEqual(4096);
});

it("observes a prompt with no text without recording a contract failure (ADR-0635)", async () => {
  const root = await repositoryWithRules(rules);
  for (const prompt of ["", "  \n"]) {
    const prepared = await prepareTerminalInstructionPreamble({
      root,
      preamble: "Lervo compact terminal context.",
      maximumBytes: 4096,
      prompt,
      sourceSnapshotId: "ksnap_fixture",
    });
    expect(JSON.stringify(prepared.quality)).not.toContain("context_contract_invalid");
  }
});

it("records the quality observation only for a context a prompt asked for", async () => {
  const root = await repositoryWithRules(rules);
  const evidence = {
    schemaVersion: 1,
    projectId: "prj_terminalrules",
    observedAt: new Date().toISOString(),
    readers: [
      {
        readerId: "reader_fixture01",
        readerKind: "local",
        peerIdentityHash: null,
        capabilities: createEventReaderCapabilities(),
      },
    ],
  };
  const activation = await planEventWriterActivation({
    repositoryRoot: root,
    evidence,
    targetEventSchemaVersion: 6,
  });
  await applyEventWriterActivationPlan({
    plan: activation,
    approval: activation.planId,
    currentEvidence: evidence,
  });
  const qualityEvents = async () => {
    const storage = await openProjectStorage(root);
    try {
      return storage.events.list().filter((event) => event.type === "context.quality.prepared")
        .length;
    } finally {
      await storage.close();
    }
  };
  const prepare = (record?: boolean) =>
    prepareTerminalInstructionPreamble({
      root,
      preamble: "Lervo compact terminal context.",
      maximumBytes: 4096,
      prompt: "",
      sourceSnapshotId: "ksnap_fixture",
      ...(record === undefined ? {} : { record }),
    });
  // The context server's warming prepared this every minute in each process, and each one became
  // a recorded observation of a prompt nobody sent.
  await prepare(false);
  expect(await qualityEvents()).toBe(0);
  await prepare();
  expect(await qualityEvents()).toBe(1);
});
