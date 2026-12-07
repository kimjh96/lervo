import { describe, expect, it } from "vitest";

import { eventTypesV21, validateSchema, workRecordEventTypes } from "@lervo/schemas";

import { workRecordEventSchemaVersion } from "../src/event-schema-versions.js";
import {
  workRecordPayloadAllowlists,
  workRecordPayloadSchemas,
} from "../src/work-record-payload.js";

const at = "2026-12-02T10:00:00.000Z";
const agent = { kind: "agent", agentId: "agt_a1", workspaceId: "wsp_b2" };
const record = {
  itemId: `pli_${"a".repeat(24)}`,
  revision: 1,
  title: "Write the store",
  doneWhen: "Its tests pass",
  requester: { kind: "owner" },
  worker: agent,
  with: agent,
  parentId: null,
  after: [],
  state: "open",
  result: null,
  again: false,
  askedOf: [],
  handedBy: [],
  sentBack: null,
  question: false,
  urgent: false,
  stopped: null,
  reviews: null,
  verdicts: [],
  callRevision: 1,
  createdAt: at,
};
const changed = (fields: object = {}) => ({
  record: { ...record, ...fields },
  cause: "assigned",
  by: { kind: "owner" },
  occurredAt: at,
});
const valid = (schema: string, payload: unknown) =>
  validateSchema(schema as never, payload as never).valid;

describe("work record events (ADR-0700)", () => {
  it("are new at 22, so a 0.80.0 reader refuses them", () => {
    expect(workRecordEventSchemaVersion).toBe(22);
    for (const type of workRecordEventTypes) expect(eventTypesV21).not.toContain(type);
  });

  it("have a payload schema and an allowlist each", () => {
    for (const type of workRecordEventTypes) {
      expect(workRecordPayloadAllowlists[type].length).toBeGreaterThan(0);
      expect(workRecordPayloadSchemas[type]).toMatch(/^planWork/u);
    }
  });

  it("carry the whole record and nothing else", () => {
    expect(valid("planWorkChangedEventPayload", changed())).toBe(true);
    for (const field of Object.keys(record))
      expect(valid("planWorkChangedEventPayload", changed({ [field]: undefined }))).toBe(false);
    expect(valid("planWorkChangedEventPayload", changed({ message: "text" }))).toBe(false);
  });

  it("name one worker and one party with the move", () => {
    expect(valid("planWorkChangedEventPayload", changed({ worker: [agent, agent] }))).toBe(false);
    expect(valid("planWorkChangedEventPayload", changed({ with: null }))).toBe(false);
    expect(valid("planWorkChangedEventPayload", changed({ worker: { kind: "owner" } }))).toBe(
      false,
    );
  });

  it("name Lervo as a requester or a party with the move, and as no worker (ADR-0726)", () => {
    const lervo = { kind: "lervo" };
    expect(valid("planWorkChangedEventPayload", changed({ requester: lervo }))).toBe(true);
    expect(valid("planWorkChangedEventPayload", changed({ with: lervo }))).toBe(true);
    expect(valid("planWorkChangedEventPayload", { ...changed(), by: lervo })).toBe(true);
    expect(
      valid("planWorkChangedEventPayload", changed({ requester: { kind: "lervo", x: 1 } })),
    ).toBe(false);
  });

  it("let only a usage limit have a time", () => {
    const hold = { agentId: "agt_a1", workspaceId: "wsp_b2", occurredAt: at };
    const held = (fields: object) => valid("planWorkHeldEventPayload", { ...hold, ...fields });
    expect(held({ reason: "stopped", until: null })).toBe(true);
    expect(held({ reason: "limited", until: at })).toBe(true);
    expect(held({ reason: "limited", until: null })).toBe(true);
    expect(held({ reason: null, until: null })).toBe(true);
    expect(held({ reason: "gone", until: null })).toBe(true);
    expect(held({ reason: "stopped", until: at })).toBe(false);
    expect(held({ reason: "gone", until: at })).toBe(false);
  });

  it("hold no text longer than one short line", () => {
    expect(valid("planWorkChangedEventPayload", changed({ title: "a".repeat(241) }))).toBe(false);
    expect(valid("planWorkChangedEventPayload", changed({ doneWhen: "" }))).toBe(false);
  });

  it("keep of a name that called nobody only agent IDs and the turn, and a bounded number", () => {
    const named = (fields: object) =>
      valid("planWorkUnbackedEventPayload", {
        agentId: "agt_a1",
        workspaceId: "wsp_b2",
        named: ["agt_c3"],
        itemId: null,
        providerSessionDigest: null,
        occurredAt: at,
        ...fields,
      });
    expect(named({})).toBe(true);
    expect(named({ named: [] })).toBe(true);
    expect(named({ itemId: record.itemId })).toBe(true);
    expect(named({ named: ["@Orin, please look"] })).toBe(false);
    expect(named({ named: ["agt_c3", "agt_c3"] })).toBe(false);
    expect(named({ named: Array.from({ length: 17 }, (_, n) => `agt_n${n}`) })).toBe(false);
    expect(named({ text: "@Orin" })).toBe(false);
  });

  it("keep of a backed name only agent and record IDs, at least one and a bounded number", () => {
    const pair = { agentId: "agt_c3", itemId: record.itemId };
    const backed = (fields: object) =>
      valid("planWorkBackedEventPayload", {
        agentId: "agt_a1",
        workspaceId: "wsp_b2",
        backed: [pair],
        itemId: null,
        providerSessionDigest: null,
        occurredAt: at,
        ...fields,
      });
    expect(backed({})).toBe(true);
    expect(backed({ itemId: record.itemId })).toBe(true);
    expect(backed({ backed: [] })).toBe(false);
    expect(backed({ backed: [pair, pair] })).toBe(false);
    expect(backed({ backed: [{ ...pair, text: "@Orin" }] })).toBe(false);
    expect(backed({ backed: [{ agentId: "agt_c3", itemId: "the store" }] })).toBe(false);
    const many = Array.from({ length: 17 }, (_, n) => ({ ...pair, agentId: `agt_n${n}` }));
    expect(backed({ backed: many })).toBe(false);
  });
});
