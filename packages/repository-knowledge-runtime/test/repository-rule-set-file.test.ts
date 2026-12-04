// ADR-0719: the built set of the rules for every action is checked against the store's later
// events only, and a file that does not read as a set is never delivered.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readRepositoryRuleSetFile,
  repositoryRuleSetPath,
  repositoryRuleSetStale,
} from "../src/repository-rule-set-file.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store whose events after `afterSeq` are `events`, as the event store lists them. */
function store(events: { seq: number; type: string; payload: unknown }[]) {
  return {
    events: {
      list: (options: { afterSeq?: number; types?: readonly string[] }) =>
        events.filter(
          (event) =>
            event.seq > (options.afterSeq ?? 0) &&
            (options.types === undefined || options.types.includes(event.type)),
        ),
    },
  } as unknown as Parameters<typeof repositoryRuleSetStale>[0];
}

const version = (seq: number, kinds: string[]) => ({
  seq,
  type: "knowledge.version.published",
  payload: { itemChanges: kinds.map((kind) => ({ kind })) },
});

describe("the built set beside the store (ADR-0719)", () => {
  it("is stale only after a version that touched rules or profiles, or a migration", () => {
    const set = { seq: 10 };
    expect(repositoryRuleSetStale(store([version(9, ["owner_rule"])]), set)).toBe(false);
    expect(repositoryRuleSetStale(store([version(11, ["agent_memory"])]), set)).toBe(false);
    expect(repositoryRuleSetStale(store([version(11, ["owner_rule"])]), set)).toBe(true);
    expect(repositoryRuleSetStale(store([version(12, ["rule_profile"])]), set)).toBe(true);
    expect(
      repositoryRuleSetStale(
        store([{ seq: 11, type: "knowledge.migration.recorded", payload: {} }]),
        set,
      ),
    ).toBe(true);
  });

  it("reads a set, and refuses a file that is absent or not a set", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-rule-set-file-"));
    roots.push(directory);
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "absent" });
    await mkdir(join(directory, "delivery"), { recursive: true });
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify({ schemaVersion: 1 }));
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "invalid" });
    const set = {
      schemaVersion: 1,
      authority: "store",
      emptyHost: false,
      version: 3,
      seq: 7,
      ruleSetDigest: "sha256:r",
      deliverySetDigest: "sha256:d",
      builtAt: "2026-12-04T00:00:00.000Z",
      unreadable: [],
      rules: [{ ruleId: "rule_a", contentHash: "sha256:a", block: "Owner rule rule_a:\n# A" }],
    };
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify(set));
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "read", set });
    await writeFile(
      repositoryRuleSetPath(directory),
      JSON.stringify({ ...set, rules: [{ ruleId: "rule_a" }] }),
    );
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "invalid" });
  });
});
