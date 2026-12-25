import { describe, expect, it } from "vitest";

import { withSessionEnforcementState } from "../src/terminal-knowledge-enforcement.js";
import type { TerminalKnowledgeSession } from "../src/terminal-knowledge-session.js";

const rules = { deliverySetDigest: "sha256:set", version: 7 };

const session = (writtenPaths?: string[]): TerminalKnowledgeSession => ({
  delivered: {},
  deniedScopes: [],
  preToolHookObservedAt: "2026-12-21T00:00:00.000Z",
  ...(writtenPaths === undefined ? {} : { writtenPaths }),
});

describe("the session's written paths at a tool call (ADR-0860)", () => {
  it("keeps a write's paths, newest last, and none of a possible write's", () => {
    const next = withSessionEnforcementState(session(["docs/a.md", "apps/b.ts"]), rules, [
      { kind: "write", paths: ["pnpm", "test", "docs/c.md"], possible: true },
      { kind: "write", paths: ["docs/a.md"] },
    ]);
    expect(next.writtenPaths).toEqual(["apps/b.ts", "docs/a.md"]);
  });

  it("keeps the files an earlier command was found to have written (ADR-0886)", () => {
    const next = withSessionEnforcementState(session(), rules, [
      { kind: "written", paths: ["apps/b.ts"] },
    ]);
    expect(next.writtenPaths).toEqual(["apps/b.ts"]);
  });

  it("leaves the written paths as they were when the call only may write", () => {
    const next = withSessionEnforcementState(session(), rules, [
      { kind: "write", paths: ["docs/c.md"], possible: true },
    ]);
    expect(next.writtenPaths).toBeUndefined();
    expect(next.baseline).toEqual({ deliverySetDigest: "sha256:set", version: 7 });
  });
});
