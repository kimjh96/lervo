import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import * as knowledge from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import {
  CANONICAL_TARGET,
  INTEGRATED_REQUIREMENT,
  canonicalIntegrationFixture,
} from "./canonical-integration-fixture.js";

const harnesses: Awaited<ReturnType<typeof canonicalIntegrationFixture>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { f } of harnesses.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const REF = "refs/heads/knowledge-integration";
const git = (root: string, ...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** A bridged repository whose reviewed draft rewrites `target`. */
async function bridged(target: string) {
  const created = await canonicalIntegrationFixture({ bridged: true, target });
  harnesses.push(created);
  const { root } = created.f;
  const recordPath = created.bridgeRecordPath!;
  const live = (path: string) => readFile(resolve(root, path), "utf8");
  return {
    ...created,
    root,
    recordPath,
    live,
    onRef: (path: string) => git(root, "show", `${REF}:${path}`),
    ref: () => git(root, "rev-parse", REF).trim(),
    before: { record: await live(recordPath), agents: await live("AGENTS.md") },
  };
}

/** The entrypoint hashes a record names. */
function bound(record: string) {
  const { canonical, target } = parse(record) as Record<
    "canonical" | "target",
    { contentHash: string }
  >;
  return [canonical.contentHash, target.contentHash];
}

describe("a canonical integration draft for a bridged entrypoint (ADR-0912)", () => {
  it(
    "commits and applies the record bound to the entrypoint bytes it writes",
    { timeout: 60_000 },
    async () => {
      const { root, recordPath, integrate, live, onRef, ref, before } = await bridged("AGENTS.md");
      const base = ref();
      expect(await integrate()).toMatchObject({ state: "current", failureCode: null });
      const agents = await live("AGENTS.md");
      expect(agents).toContain(INTEGRATED_REQUIREMENT);
      const record = await live(recordPath);
      expect(record).not.toBe(before.record);
      expect(bound(record)).toEqual(
        [agents, await live("CLAUDE.md")].map((text) => knowledge.sha256(text)),
      );
      expect(onRef("AGENTS.md")).toBe(agents);
      expect(onRef(recordPath)).toBe(record);
      // One commit carries both, so no state of the ref holds a record its entrypoint left behind.
      const commits = git(root, "log", "--format=%H", `${base}..${REF}`, "--", "AGENTS.md");
      expect(commits).toBe(git(root, "log", "--format=%H", `${base}..${REF}`, "--", recordPath));
      expect(commits.trim().split("\n")).toHaveLength(1);
    },
  );

  it(
    "leaves the live entrypoint and record together when the root apply is refused",
    { timeout: 60_000 },
    async () => {
      const { recordPath, integrate, live, before } = await bridged("AGENTS.md");
      const apply = knowledge.applyDurableKnowledgeOperations;
      let written: string[] = [];
      vi.spyOn(knowledge, "applyDurableKnowledgeOperations").mockImplementation((input) =>
        apply({
          ...input,
          recordApplied: async () => {
            written = [await live("AGENTS.md"), await live(recordPath)];
            throw new KnowledgeConvergenceRuntimeError("knowledge_verification_failed");
          },
        }),
      );
      await expect(integrate()).rejects.toMatchObject({ code: "knowledge_verification_failed" });
      expect(written[0]).not.toBe(before.agents);
      expect(written[1]).not.toBe(before.record);
      expect(await live("AGENTS.md")).toBe(before.agents);
      expect(await live(recordPath)).toBe(before.record);
    },
  );

  it(
    "leaves the record alone when the draft is another document",
    { timeout: 60_000 },
    async () => {
      const { recordPath, integrate, live, onRef, before } = await bridged(CANONICAL_TARGET);
      expect(await integrate()).toMatchObject({ state: "current", failureCode: null });
      expect(await live(CANONICAL_TARGET)).toContain(INTEGRATED_REQUIREMENT);
      expect(await live(recordPath)).toBe(before.record);
      expect(onRef(recordPath)).toBe(before.record);
    },
  );
});
