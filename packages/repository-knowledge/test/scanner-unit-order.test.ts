import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

// ADR-0842: the scan orders units by code units. A snapshot id hashes the unit versions in that
// order, so it stays the id a locale comparison gave only while every id keeps its hexadecimal form.
it("orders units as a locale comparison did, because every unit id is one prefix and hex", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-unit-order-"));
  roots.push(root);
  await mkdir(resolve(root, "src"));
  await mkdir(resolve(root, "docs"));
  const sections = Array.from({ length: 40 }, (_, index) => `## 절 ${index}\n본문 ${index}\n`);
  const symbols = Array.from(
    { length: 40 },
    (_, index) => `export function Symbol${index}(): number { return ${index}; }\n`,
  );
  await writeFile(resolve(root, "README.md"), `# 문서\n${sections.join("")}`);
  await writeFile(resolve(root, "docs/Upper.md"), `# Upper\n## Zeta\nz\n## alpha\na\n`);
  await writeFile(resolve(root, "src/main.ts"), symbols.join(""));
  await writeFile(resolve(root, "config.json"), '{"B":1,"a":{"한":2},"_":3}\n');
  const scan = await scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId: "prj_unitorder",
    policy: defaultRepositoryKnowledgePolicy,
    observeRevision: async () => ({ status: "unavailable", reason: "git_head_unavailable" }),
  });
  expect(scan.units.length).toBeGreaterThan(80);
  for (const unit of scan.units) {
    expect(unit.unitId).toMatch(/^unit_[a-f0-9]{24}$/u);
    expect(unit.unitVersionId).toMatch(/^uv_[a-f0-9]{24}$/u);
  }
  const localeOrder = [...scan.units].sort(
    (left, right) =>
      left.unitId.localeCompare(right.unitId) ||
      left.unitVersionId.localeCompare(right.unitVersionId),
  );
  expect(scan.units.map((unit) => unit.unitVersionId)).toEqual(
    localeOrder.map((unit) => unit.unitVersionId),
  );
});
