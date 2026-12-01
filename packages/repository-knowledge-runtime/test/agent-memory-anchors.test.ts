import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  anchorKey,
  type AgentMemoryEntry,
  type Anchor,
  type AnchorState,
  type PlanLedger,
} from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentMemoryAnchorStates,
  anchorView,
  cacheAgentMemoryAnchorStates,
  residentAnchors,
} from "../src/agent-memory-anchors.js";
import type { StoredAgentMemory } from "../src/agent-memory-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const now = new Date("2026-12-01T12:00:00.000Z");
const pr: Anchor = { kind: "pull_request", repository: "o/r", number: 888, commit: "aaaaaaa" };
const plan: Anchor = { kind: "plan_item", itemId: `pli_${"c".repeat(24)}` };

function stored(anchors: Anchor[], kind: AgentMemoryEntry["kind"] = "decision"): StoredAgentMemory {
  return {
    itemId: `memory_${"1".repeat(24)}`,
    contentHash: `sha256:${"1".repeat(64)}`,
    version: 1,
    entry: {
      schemaVersion: 1,
      agentId: `agt_${"a".repeat(24)}`,
      workspaceId: null,
      subject: "a/b",
      kind,
      text: "x",
      scope: { paths: [], actions: [] },
      source: { origin: "agent_record", sessionDigest: null, workDigest: null, evidence: [] },
      anchors,
      closesOn: kind === "commitment" ? anchors : [],
      level: "agent",
      recordedAt: now.toISOString(),
    },
  };
}

const moved: AnchorState = {
  verdict: "moved",
  anchor: pr,
  now: {
    kind: "pull_request",
    pullRequest: { state: "open", head: "b".repeat(40), commitOnBranch: true },
  },
  checkedAtMs: now.getTime(),
};

describe("agent memory anchors (ADR-0693)", () => {
  it("shows a moved or closed anchor as stale with its current state, and an unchecked one unknown", () => {
    expect(anchorView(moved)).toEqual({ state: "stale", note: `head now ${"b".repeat(9)}` });
    expect(
      anchorView({
        ...moved,
        verdict: "closed",
        now: {
          kind: "pull_request",
          pullRequest: { state: "merged", head: "b".repeat(40), commitOnBranch: null },
        },
      }),
    ).toEqual({ state: "stale", note: "merged" });
    expect(
      anchorView({ verdict: "unverified", anchor: pr, reason: "timeout", checkedAtMs: 0 }),
    ).toEqual({
      state: "unknown",
      note: null,
    });
  });

  it("checks commitments' closes first, and only pull requests and tags in the resident", () => {
    const file: Anchor = { kind: "file", path: "a.ts", sha256: `sha256:${"0".repeat(64)}` };
    expect(residentAnchors([stored([pr, file, plan]), stored([plan], "commitment")])).toEqual([
      plan,
      pr,
    ]);
  });

  it("reads files and plan items fresh, and the resident's answer for 30 minutes", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-memory-anchors-"));
    roots.push(root);
    await writeFile(resolve(root, "a.ts"), "export {};\n");
    const digest = `sha256:${createHash("sha256").update("export {};\n").digest("hex")}`;
    const same: Anchor = { kind: "file", path: "a.ts", sha256: digest };
    const changed: Anchor = { kind: "file", path: "a.ts", sha256: `sha256:${"0".repeat(64)}` };
    const gone: Anchor = { kind: "file", path: "gone.ts", sha256: digest };
    const ledger = {
      items: new Map([[plan.itemId, { itemId: plan.itemId, state: "done" }]]),
    } as unknown as PlanLedger;
    await cacheAgentMemoryAnchorStates(root, [moved], now);
    const states = (at: Date) =>
      agentMemoryAnchorStates({
        root,
        entries: [stored([same, changed, gone, plan, pr])],
        readPlanLedger: () => ledger,
        now: at,
      });
    const fresh = await states(now);
    expect(fresh.get(anchorKey(same))).toEqual({ state: "current", note: null });
    expect(fresh.get(anchorKey(changed))).toEqual({ state: "stale", note: "changed" });
    expect(fresh.get(anchorKey(gone))).toEqual({ state: "stale", note: "deleted" });
    expect(fresh.get(anchorKey(plan))).toEqual({ state: "stale", note: "done" });
    expect(fresh.get(anchorKey(pr))?.state).toBe("stale");
    const later = await states(new Date(now.getTime() + 31 * 60_000));
    expect(later.get(anchorKey(pr))).toEqual({ state: "unknown", note: null });
  });
});
