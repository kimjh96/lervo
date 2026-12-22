import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readSendBackRecord } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import {
  claimAssignmentScopes,
  stopAssignmentScopes,
  type AssignmentScopePorts,
} from "../src/assignment-scope-check.js";

import { givenOut, ownerSaid, scopeJudge } from "./assignment-scope-fixture.js";
import { now } from "./turn-judgment-fixture.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const session = { provider: "claude" as const, providerSessionId: "session-1" };

async function setUp(fields: Partial<AssignmentScopePorts> = {}) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-assignment-scope-"));
  roots.push(root);
  const calls: string[] = [];
  const opened: unknown[] = [];
  const ports: AssignmentScopePorts = {
    openAsk: async (...asked) => {
      opened.push(asked);
      return {
        judge: { provider: "claude", model: "strong-model" },
        ask: scopeJudge("narrower", calls),
      };
    },
    ownerWords: async () => ownerSaid,
    now: () => now,
    ...fields,
  };
  const input = { evidenceRoot: root, session, agentId: "agt_noel", records: [givenOut] };
  const entries = async () =>
    (await readSendBackRecord(root, session))?.assignments?.entries ?? null;
  return { root, ports, input, calls, opened, entries };
}

describe("the judge of work an agent gives out (ADR-0883)", () => {
  it("claims an assignment before it is judged, and records what the owner's words ask beyond it", async () => {
    const { root, ports, input, opened, entries } = await setUp();
    const judge = await claimAssignmentScopes(input, ports);
    expect(opened).toEqual([]);
    expect(await entries()).toMatchObject([{ result: "pending", claimedAt: now.toISOString() }]);
    await judge(9_000);
    expect(opened).toEqual([["claude", 9_000, "strong"]]);
    expect(await entries()).toMatchObject([
      {
        itemId: givenOut.assignment!.itemId,
        title: "Rust 폴더",
        result: "narrower",
        quote: "모두에게 고쳐 주세요.",
        leftOut: "Rust가 아닌 저장소가 빠졌어요.",
        saidAt: ownerSaid.turns[0]!.saidAt,
      },
    ]);
    const day = now.toISOString().slice(0, 10);
    const recorded = await readFile(
      resolve(root, `.lervo/state/knowledge/judgment-calls/${day}.jsonl`),
      "utf8",
    );
    expect(recorded.match(/"assignment_scope"/gu)).toHaveLength(2);
    expect(recorded).toContain("strong-model");
  });

  it("judges an assignment once when two judgments read it together", async () => {
    const { ports, input, calls } = await setUp();
    const both = await Promise.all([
      claimAssignmentScopes(input, ports),
      claimAssignmentScopes(input, ports),
    ]);
    await Promise.all(both.map((judge) => judge(9_000)));
    await (
      await claimAssignmentScopes(input, ports)
    )(9_000);
    expect(calls).toEqual(["judge", "check"]);
  });

  it("opens nothing and writes nothing for records that give no work to another agent", async () => {
    const { root, ports, input, opened } = await setUp();
    const { assignment: _given, ...own } = givenOut;
    await (
      await claimAssignmentScopes({ ...input, records: [own] }, ports)
    )(9_000);
    expect(opened).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it("leaves an assignment unchecked, never passed, when the owner's words cannot be read", async () => {
    const { ports, input, calls, entries } = await setUp({
      ownerWords: async () => {
        throw new Error("store");
      },
    });
    await (
      await claimAssignmentScopes(input, ports)
    )(9_000);
    expect(calls).toEqual([]);
    expect(await entries()).toMatchObject([
      { result: "unchecked", reason: "owner_words_unreadable" },
    ]);
  });

  it("keeps the claim and never rejects when no provider call can be opened", async () => {
    const { ports, input, entries } = await setUp({
      openAsk: async () => {
        throw new Error("no provider");
      },
    });
    await (
      await claimAssignmentScopes(input, ports)
    )(9_000);
    expect(await entries()).toMatchObject([{ result: "pending" }]);
  });

  it("judges nothing at the Stop of a session that is no agent's", async () => {
    const { root, ports } = await setUp();
    expect(stopAssignmentScopes({ evidenceRoot: root, ...session }, null, ports, 9_000)).toBeNull();
  });
});
