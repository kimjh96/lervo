import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { inspectOperatingAttention } from "../src/operating-attention-inspection.js";
import { privateRecordAttentionItems } from "../src/private-record-attention.js";
import { repository, useSessionFixture } from "./agent-session-fixture.js";

useSessionFixture();

// pli_3f687473: a private record that did not read is named where the owner and agents look.

const observedAt = new Date("2026-12-26T10:00:00.000Z");
const record = (minute: number) => ({
  path: ".lervo/state/knowledge/agent-memory/growth.json",
  keptAt: `.lervo/state/knowledge/set-aside/agent-memory--growth.json.json.${minute}`,
  reason: "json" as const,
  at: `2026-12-26T09:0${minute}:00.000Z`,
});

describe("private records kept aside", () => {
  it("are no item when there is none, or when they could not be listed", () => {
    expect(privateRecordAttentionItems([], observedAt)).toEqual([]);
    expect(privateRecordAttentionItems(null, observedAt)).toEqual([]);
    expect(privateRecordAttentionItems(undefined, observedAt)).toEqual([]);
  });

  it("are one item that counts all, names the newest five, and ages from the oldest", () => {
    const [item, ...rest] = privateRecordAttentionItems(
      [0, 1, 2, 3, 4, 5, 6].map(record),
      observedAt,
    );
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      kind: "private_records_set_aside",
      count: 7,
      records: [6, 5, 4, 3, 2].map(record),
      since: record(0).at,
      ageSeconds: 3600,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
    });
    expect(item!.instruction).toContain("7 private knowledge records did not read and were kept");
    expect(item!.instruction).toContain(`${record(6).path} (json) at ${record(6).keptAt}`);
  });

  it("say one record in the singular", () => {
    const [item] = privateRecordAttentionItems([record(1)], observedAt);
    expect(item!.instruction).toMatch(/^One private knowledge record did not read and was kept/u);
  });

  it("reach the repository's attention report", async () => {
    const { root } = await repository();
    const shown = async () =>
      (await inspectOperatingAttention({ repositoryRoot: root })).items.filter(
        (item) => item.kind === "private_records_set_aside",
      );
    expect(await shown()).toEqual([]);
    const directory = resolve(root, ".lervo/state/knowledge/set-aside");
    await mkdir(directory, { recursive: true });
    const name = `agent-memory--growth.json.size.${Date.now() - 1000}`;
    await writeFile(resolve(directory, name), "x");
    expect(await shown()).toMatchObject([
      { count: 1, records: [{ path: record(0).path, reason: "size" }] },
    ]);
  });
});
