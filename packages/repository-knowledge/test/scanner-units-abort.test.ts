import { tmpdir } from "node:os";

import { afterEach, expect, it, vi } from "vitest";

import { sha256 } from "../src/integrity.js";
import * as repositorySourceUnits from "../src/repository-source-units.js";
import { extractScanUnits, memoizedScanUnits } from "../src/scanner-units.js";
import type { RepositoryKnowledgeScanInput } from "../src/scanner-intake.js";
import { clearSourceUnitMemo } from "../src/source-unit-memo.js";
import type { RepositorySource } from "../src/types.js";

afterEach(() => {
  vi.restoreAllMocks();
  clearSourceUnitMemo();
});

const code = "export function alpha() {\n  return 1;\n}\n";

function sources(count: number): RepositorySource[] {
  return Array.from({ length: count }, (_, index) => {
    const content = `${code}// ${index}\n`;
    return {
      sourceId: `src_f${index}`,
      path: `src/f${index}.ts`,
      kind: "code",
      status: "included",
      classification: "ordinary",
      byteCount: Buffer.byteLength(content),
      contentHash: sha256(content),
      content,
    } as RepositorySource;
  });
}

function scan(signal: AbortSignal): RepositoryKnowledgeScanInput {
  return {
    repositoryRoot: tmpdir(),
    projectId: "prj_unitsabort",
    policy: {} as RepositoryKnowledgeScanInput["policy"],
    signal,
  };
}

// Sources whose text the scan already holds never wait on a read, so without a yield the whole
// extraction runs as one microtask chain and a deadline timer cannot fire until it has finished.
it("lets a deadline that falls due during extraction stop it before the remaining sources", async () => {
  const extracted = vi.spyOn(repositorySourceUnits, "extractUnitsWithOutcome");
  const controller = new AbortController();
  const all = sources(2000);
  setTimeout(() => controller.abort(), 0);
  await expect(
    extractScanUnits({
      scan: scan(controller.signal),
      sources: all,
      supplementalByPath: new Map(),
      fingerprint: undefined,
      supply: memoizedScanUnits,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(extracted.mock.calls.length).toBeGreaterThan(0);
  expect(extracted.mock.calls.length).toBeLessThan(all.length);
});

it("extracts every source when nothing aborts", async () => {
  const all = sources(100);
  const { included, units } = await extractScanUnits({
    scan: scan(new AbortController().signal),
    sources: all,
    supplementalByPath: new Map(),
    fingerprint: undefined,
    supply: memoizedScanUnits,
  });
  expect(included).toHaveLength(all.length);
  expect(new Set(units.map((unit) => unit.sourceId)).size).toBe(all.length);
});
