import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { createWorkstreamStartPlan } from "../src/index.js";
import { startDraftResult } from "../src/workstream-snapshot.js";

const bookkeeping = {
  recordedAt: "2026-11-30T00:00:00.000Z",
  repositoryHead: null,
};

const draft = {
  schemaVersion: 1,
  status: "active",
  title: "Name the refused start field",
  objective: "Let an agent see which start draft field Lervo refused.",
  nextActions: ["Fix the draft."],
  blockers: [],
  notes: [],
  references: [{ path: "docs/specifications/execution.md", label: "Execution contract" }],
};

function problem(value: unknown): string | null {
  const result = startDraftResult("prj_start_draft", value, null, bookkeeping);
  return "problem" in result ? result.problem : null;
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("workstream start drafts", () => {
  it("accepts a complete draft", () => {
    expect(problem(draft)).toBeNull();
  });

  it("names the field behind each refusal", () => {
    const { schemaVersion: _schemaVersion, ...withoutSchemaVersion } = draft;
    const { references: _references, ...withoutReferences } = draft;
    expect(problem(withoutSchemaVersion)).toContain("schemaVersion");
    expect(problem(withoutReferences)).toContain("references");
    expect(problem({ ...draft, revision: 2 })).toMatch(
      /^unsupported field revision; the service sets /,
    );
    expect(problem({ ...draft, workstreamId: "wks_x", origin: {} })).toMatch(
      /^unsupported field workstreamId, origin;/,
    );
    expect(problem({ ...draft, nextActions: [""] })).toContain("/nextActions/0");
    expect(problem({ ...draft, references: [{ path: "docs/a.md" }] })).toContain("/references/0");
    expect(problem({ ...draft, references: [{ path: "docs/a.md" }] })).toContain("label");
    expect(
      problem({ ...draft, references: [{ path: "docs/a.md", label: "A", note: "x" }] }),
    ).toMatch(/^\/references\/0 .*additional properties: note$/);
    expect(problem({ ...draft, foo: 1 })).toBe("unsupported field foo");
    expect(problem({ ...draft, a: 1, b: 1, c: 1, revision: 2, e: 1 })).toBe(
      "unsupported field a, b, c, 2 more; the service sets workstreamId, revision, origin",
    );
    expect(problem({ ...draft, ["x".repeat(500)]: 1 })).toBe(
      `unsupported field ${"x".repeat(64)}…`,
    );
    expect(problem({ ...draft, status: "wip" })).toMatch(/^\/status .*\(active, /);
    expect(problem([draft])).toBe("the draft is not a JSON object");
  });

  it("puts the refused field in the invalid_draft blocker", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-workstream-start-draft-"));
    roots.push(root);
    await applyInitPlan(
      await createInitPlan({
        root,
        projectId: "prj_start_draft",
        now: new Date("2026-11-30T00:00:00.000Z"),
      }),
    );
    const { schemaVersion: _schemaVersion, ...withoutSchemaVersion } = draft;
    const plan = await createWorkstreamStartPlan({
      repositoryRoot: root,
      projectId: "prj_start_draft",
      draft: withoutSchemaVersion,
      bookkeeping,
    });
    expect(plan.status).toBe("blocked");
    expect(plan.blockers).toHaveLength(1);
    expect(plan.blockers[0]?.code).toBe("invalid_draft");
    expect(plan.blockers[0]?.message).toContain("schemaVersion");
  });
});
