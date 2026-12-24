import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { restartReport } from "../scripts/restart-report.mjs";

describe("restartReport", () => {
  let folder: string;
  let path: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "lervo-restart-report-"));
    path = join(folder, "report.json");
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it("answers a report that names an error, so the run stops there and shows it", () => {
    const refused = { scenario: "chunk-restart-light", error: "measure_window_hidden" };
    writeFileSync(path, JSON.stringify(refused));
    expect(restartReport(path)).toEqual(refused);
  });

  it.each(["failed", "loaded"])("answers a report of the %s view", (view) => {
    writeFileSync(path, JSON.stringify({ view }));
    expect(restartReport(path)).toEqual({ view });
  });

  it("answers nothing while the report is absent, partly written, or says neither", () => {
    expect(restartReport(path)).toBeUndefined();
    writeFileSync(path, '{"view":"fai');
    expect(restartReport(path)).toBeUndefined();
    writeFileSync(path, "{}");
    expect(restartReport(path)).toBeUndefined();
  });
});
