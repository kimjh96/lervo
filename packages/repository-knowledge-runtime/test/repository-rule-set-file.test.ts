// ADR-0719: the built set of the rules for every action is checked against the store's later
// events only, and a file that does not read as a set is never delivered.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { REPOSITORY_RULE_SET_SCHEMA_VERSION } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it } from "vitest";

import {
  advanceRepositoryRuleSetPosition,
  readRepositoryRuleSetFile,
  repositoryRuleSetFreshness,
  repositoryRuleSetPath,
  type RepositoryRuleSetFile,
} from "../src/repository-rule-set-file.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A store whose events after `afterSeq` are `events`, as the event store lists them. */
function store(events: { seq: number; type: string; payload: unknown }[]) {
  return {
    events: {
      list: (options: { afterSeq?: number; limit?: number; types?: readonly string[] }) =>
        events
          .filter(
            (event) =>
              event.seq > (options.afterSeq ?? 0) &&
              (options.types === undefined || options.types.includes(event.type)),
          )
          .slice(0, options.limit),
    },
  } as unknown as Parameters<typeof repositoryRuleSetFreshness>[0];
}

const version = (seq: number, kinds: string[]) => ({
  seq,
  type: "knowledge.version.published",
  payload: { itemChanges: kinds.map((kind) => ({ kind })) },
});

const ruleSet: RepositoryRuleSetFile = {
  schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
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

describe("the built set beside the store (ADR-0719)", () => {
  it("is stale only after a version that touched rules or profiles, or a migration", () => {
    const set = { seq: 10 };
    const stale = { stale: true };
    expect(repositoryRuleSetFreshness(store([version(9, ["owner_rule"])]), set)).toEqual({
      stale: false,
      checkedThrough: 10,
    });
    expect(repositoryRuleSetFreshness(store([version(11, ["agent_memory"])]), set)).toEqual({
      stale: false,
      checkedThrough: 11,
    });
    expect(repositoryRuleSetFreshness(store([version(11, ["owner_rule"])]), set)).toEqual(stale);
    expect(repositoryRuleSetFreshness(store([version(12, ["rule_profile"])]), set)).toEqual(stale);
    expect(
      repositoryRuleSetFreshness(
        store([{ seq: 11, type: "knowledge.migration.recorded", payload: {} }]),
        set,
      ),
    ).toEqual(stale);
  });

  it("reports the newest version it read across pages, and finds a rule change past the first", () => {
    const unrelated = Array.from({ length: 1000 }, (_, index) =>
      version(11 + index * 2, ["agent_memory"]),
    );
    expect(repositoryRuleSetFreshness(store(unrelated), { seq: 10 })).toEqual({
      stale: false,
      checkedThrough: 2009,
    });
    expect(
      repositoryRuleSetFreshness(store([...unrelated, version(2010, ["owner_rule"])]), {
        seq: 10,
      }),
    ).toEqual({ stale: true });
  });

  it("moves a kept set past versions that left the rules unchanged, never past what was read", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-rule-set-file-"));
    roots.push(directory);
    await mkdir(join(directory, "delivery"), { recursive: true });
    const kept: RepositoryRuleSetFile = { ...ruleSet, seq: 10 };
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify(kept));
    const before = [version(11, ["agent_memory"]), version(12, ["skill"])];
    const freshness = repositoryRuleSetFreshness(store(before), kept);
    expect(freshness).toEqual({ stale: false, checkedThrough: 12 });

    expect(await advanceRepositoryRuleSetPosition({ directory }, kept, 12)).toBe(true);
    const advanced = await readRepositoryRuleSetFile(directory);
    expect(advanced).toEqual({ status: "read", set: { ...kept, seq: 12 } });
    // Nothing is written when the position would not move, nor for a set not kept beside the store.
    expect(await advanceRepositoryRuleSetPosition({ directory }, { ...kept, seq: 12 }, 12)).toBe(
      false,
    );
    expect(
      await advanceRepositoryRuleSetPosition(
        { directory },
        { ...kept, authority: "repository" },
        13,
      ),
    ).toBe(false);
    expect(await advanceRepositoryRuleSetPosition({}, kept, 13)).toBe(false);

    // A rule change after what was read stays visible to the next check from the moved position.
    const after = [...before, version(13, ["owner_rule"])];
    expect(
      repositoryRuleSetFreshness(store(after), (advanced as { set: RepositoryRuleSetFile }).set),
    ).toEqual({ stale: true });
  });

  it("reads a set, and refuses a file that is absent or not a set", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-rule-set-file-"));
    roots.push(directory);
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "absent" });
    await mkdir(join(directory, "delivery"), { recursive: true });
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify({ schemaVersion: 1 }));
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "invalid" });
    const set = ruleSet;
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify(set));
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "read", set });
    // A set an earlier release kept lacks rules that belong to a set now (ADR-1050).
    await writeFile(repositoryRuleSetPath(directory), JSON.stringify({ ...set, schemaVersion: 1 }));
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "invalid" });
    await writeFile(
      repositoryRuleSetPath(directory),
      JSON.stringify({ ...set, rules: [{ ruleId: "rule_a" }] }),
    );
    expect(await readRepositoryRuleSetFile(directory)).toEqual({ status: "invalid" });
  });
});
