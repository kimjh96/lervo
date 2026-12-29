import { describe, expect, it } from "vitest";

import {
  freshnessEvidencePathAllowed,
  freshnessEvidenceFileAllowed,
} from "../src/document-freshness-evidence-path.js";

describe("the paths freshness evidence may read (ADR-1070)", () => {
  it.each([
    "src/runtime.ts",
    "docs/specs/runtime.md",
    ".lervo/knowledge",
    ".lervo/knowledge/policy.yaml",
    ".lervo/knowledge/document-layout.yaml",
    ".lervo/roles",
    ".lervo/roles/reviewer.json",
    ".lervo/generated/terminal-hooks/runtime-v2.mjs",
  ])("reads the reviewed path %s", (path) => {
    expect(freshnessEvidencePathAllowed(path)).toBe(true);
  });

  it.each([
    [".lervo/state", "the folder of a checkout's own state"],
    [".lervo/state/knowledge/freshness-cycle.json", "a checkout's own state"],
    [".lervo/data/events.sqlite", "a checkout's own data"],
    [".lervo/knowledge/document-normalizations/a.json", "a store record"],
    [".lervo/knowledge/source-lineage/a.json", "a store record"],
    ["vendor/tool/.lervo/knowledge/policy.yaml", "another project's folder"],
    [".git/FETCH_HEAD", "Git's own folder"],
    [".git/info/exclude", "Git's own folder"],
    ["../outside.md", "a path out of the repository"],
    ["/etc/hosts", "an absolute path"],
    ["", "no path"],
  ])("bars %s: %s", (path) => {
    expect(freshnessEvidencePathAllowed(path)).toBe(false);
    expect(freshnessEvidenceFileAllowed(path)).toBe(false);
  });

  it.each([
    ".env",
    ".env.production",
    "config/credentials.json",
    "certs/server.pem",
    "certs/server.key",
    "src/budget-tokens.ts",
  ])("binds %s and sends none of its bytes", (path) => {
    expect(freshnessEvidencePathAllowed(path)).toBe(true);
    expect(freshnessEvidenceFileAllowed(path)).toBe(false);
  });

  it.each([
    ".env.example",
    "packages/design-tokens/src/index.ts",
    "docs/decisions/knowledge/0100-keep-tokens-out.md",
  ])("sends %s, which no secret name covers", (path) => {
    expect(freshnessEvidenceFileAllowed(path)).toBe(true);
  });
});
