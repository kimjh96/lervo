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
const tag: Anchor = { kind: "tag", name: "v0.78.0", commit: "aaaaaaa" };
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
  anchor: tag,
  now: { kind: "tag", commit: "b".repeat(40) },
  checkedAtMs: now.getTime(),
};

describe("agent memory anchors (ADR-0693)", () => {
  it("shows a moved or closed anchor as stale with its current state, and an unchecked one unknown", () => {
    expect(anchorView(moved)).toEqual({ state: "stale", note: `now ${"b".repeat(9)}` });
    expect(anchorView({ ...moved, verdict: "closed", now: { kind: "tag", commit: null } })).toEqual(
      { state: "stale", note: "deleted" },
    );
    expect(
      anchorView({ verdict: "unverified", anchor: pr, reason: "timeout", checkedAtMs: 0 }),
    ).toEqual({
      state: "unknown",
      note: null,
    });
  });

  it("checks only tags in the resident, and nothing that would end a commitment", () => {
    const file: Anchor = { kind: "file", path: "a.ts", sha256: `sha256:${"0".repeat(64)}` };
    expect(
      residentAnchors([stored([tag, pr, file, plan]), stored([plan, pr], "commitment")]),
    ).toEqual([tag]);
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
        entries: [stored([same, changed, gone, plan, tag, pr])],
        readPlanLedger: () => ledger,
        now: at,
      });
    const fresh = await states(now);
    expect(fresh.get(anchorKey(same))).toEqual({ state: "current", note: null });
    expect(fresh.get(anchorKey(changed))).toEqual({ state: "stale", note: "changed" });
    expect(fresh.get(anchorKey(gone))).toEqual({ state: "stale", note: "deleted" });
    expect(fresh.get(anchorKey(plan))).toEqual({ state: "stale", note: "done" });
    expect(fresh.get(anchorKey(tag))?.state).toBe("stale");
    // A pull request is never checked.
    expect(fresh.get(anchorKey(pr))).toEqual({ state: "unknown", note: null });
    const later = await states(new Date(now.getTime() + 31 * 60_000));
    expect(later.get(anchorKey(tag))).toEqual({ state: "unknown", note: null });
  });
});
