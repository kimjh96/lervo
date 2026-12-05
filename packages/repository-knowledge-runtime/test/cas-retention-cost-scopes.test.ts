import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runCasRetentionPass } from "../src/cas-retention.js";
import { retentionFixture } from "./cas-retention-fixture.js";

const fixtures: Awaited<ReturnType<typeof retentionFixture>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) await f.dispose();
});

describe("CAS retention cost scopes (cycle-cost.md)", () => {
  it("names the parts of a retention pass, so a slow pass shows where its time went", async () => {
    const f = await retentionFixture();
    fixtures.push(f);
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-29T00:00:00Z"));
    const observer = observeProcessCost();
    try {
      const pass = await runCasRetentionPass(f.storage);
      expect(pass?.outcome).toBe("ran");
      const scopes = Object.keys(observer.snapshot().scopes);
      expect(scopes).toEqual(expect.arrayContaining(["roots", "files"]));
    } finally {
      observer.close();
    }
  });
});
