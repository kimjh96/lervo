import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { readLeftAssignmentsAttention } from "../src/left-assignments-attention.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function attention(content: string | null) {
  const root = await mkdtemp(join(tmpdir(), "lervo-left-assignments-"));
  roots.push(root);
  if (content !== null) {
    await mkdir(join(root, ".lervo/state/knowledge"), { recursive: true });
    await writeFile(join(root, ".lervo/state/knowledge/left-assignments.json"), content);
  }
  return readLeftAssignmentsAttention(root);
}

it("names each assignment left with its code, and how many more there are", async () => {
  expect(await attention(null)).toEqual([]);
  const note = {
    schemaVersion: 1,
    assignments: [{ assignmentId: "asg_a", code: "workforce_busy" }],
    total: 1,
  };
  expect(await attention(JSON.stringify(note))).toEqual([
    {
      code: "stage_assignment_left",
      command: expect.stringContaining("scheduler.lock"),
      detail: "1 left: asg_a (workforce_busy)",
    },
  ]);
  expect(await attention(JSON.stringify({ ...note, total: 3 }))).toMatchObject([
    { detail: "3 left: asg_a (workforce_busy) and 2 more" },
  ]);
});

it("reports a record it cannot read as unknown, never as none", async () => {
  for (const content of ["{", JSON.stringify({ schemaVersion: 1, assignments: [{}], total: 1 })])
    expect(await attention(content)).toMatchObject([
      { code: "stage_assignment_left", detail: expect.stringContaining("unknown") },
    ]);
});
