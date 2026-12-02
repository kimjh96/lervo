import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type LineAgent,
  type LineShape,
  lineShapes,
  orderedAgents,
  turnStartedAt,
} from "../src/features/conversation/model/working-line";

const agent = (
  name: string | null,
  group: string,
  extra: Partial<Pick<LineAgent, "lead" | "needsYou" | "retrying">> = {},
): LineAgent => ({
  agentId: `agt_${name ?? "x"}`,
  name,
  lead: extra.lead ?? false,
  needsYou: extra.needsYou ?? false,
  retrying: extra.retrying ?? false,
  activity: extra.needsYou ? "Needs you" : group,
  group: extra.needsYou ? "Needs you" : group,
  startedAtMs: null,
});

/** A shape as text, as the line reads it. */
function read(shape: LineShape | undefined): string {
  if (shape === undefined) return "";
  const named = (agents: readonly LineAgent[]) =>
    agents.map((each) => `${each.name} · ${each.activity}`).join(", ");
  if (shape.kind === "alone") return shape.agent.activity;
  if (shape.kind === "named") return named(shape.agents);
  const chip = `[${shape.chip.waiting ? "!" : ""}${shape.chip.agents.length}${shape.chip.label === "more" ? " more" : ""}]`;
  const groups = shape.groups.map((group) => `${group.count} ${group.group}`);
  if (shape.other > 0) groups.push(`${shape.other} other`);
  return [shape.named.length > 0 ? named(shape.named) : null, chip, groups.join(" · ") || null]
    .filter((part) => part !== null)
    .join(" ");
}

// The eight agents of Mira's mockup, in the order their turns started, Yuna leading.
const yuna = agent("Yuna", "Thinking", { lead: true });
const eight = [
  yuna,
  agent("Eren", "Read"),
  { ...agent("Juno", "Retrying", { retrying: true }), activity: "Retrying (2/10)" },
  agent("Noel", "Writing"),
  agent("Sena", "Thinking"),
  agent("Haru", "Thinking"),
  agent("Bora", "Writing"),
  agent("Mira", "Waiting"),
];
const orin = agent("Orin", "Needs you", { needsYou: true });

describe("the working line with many agents (option B, owner, 2026-12-02)", () => {
  it("reads a lead at work alone as its state alone, as before", () => {
    expect(lineShapes([yuna]).map(read)).toEqual(["Thinking"]);
    expect(lineShapes([])).toEqual([]);
  });

  it("names everyone while three or fewer work", () => {
    expect(read(lineShapes(eight.slice(0, 3))[0])).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10), Eren · Read",
    );
  });

  it("names the pinned agents and counts the rest by state past three", () => {
    expect(read(lineShapes(eight.slice(0, 5))[0])).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Read · 1 Writing · 1 Thinking",
    );
    expect(read(lineShapes(eight)[0])).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 Waiting",
    );
  });

  it("stands an agent waiting on the owner forward, in amber words", () => {
    const shapes = lineShapes([...eight, orin]);
    expect(read(shapes[0])).toBe(
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 Waiting",
    );
    expect(orderedAgents([...eight, orin]).map((each) => each.name)).toEqual([
      "Yuna",
      "Orin",
      "Juno",
      "Eren",
      "Noel",
      "Sena",
      "Haru",
      "Bora",
      "Mira",
    ]);
  });

  it("folds narrower in order: small states, then the states, then retries, then the owner's waits", () => {
    const shapes = lineShapes([...eight, orin]).map(read);
    expect(shapes).toEqual([
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 Waiting",
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 other",
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 2 other",
      // "2 Writing · 4 other" would count fewer than it folds, so the states give way.
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6 more]",
      "Yuna · Thinking, Orin · Needs you [7] 2 Writing · 2 Thinking · 1 Retrying · 1 Read · 1 Waiting",
      "Yuna · Thinking, Orin · Needs you [7] 2 Writing · 2 Thinking · 1 Retrying · 1 Read · 1 other",
      "Yuna · Thinking, Orin · Needs you [7] 2 Writing · 2 Thinking · 1 Retrying · 2 other",
      "Yuna · Thinking, Orin · Needs you [7] 2 Writing · 2 Thinking · 3 other",
      "Yuna · Thinking, Orin · Needs you [7 more]",
      // The chip that holds Orin keeps the amber dot, and the lead never folds.
      "Yuna · Thinking [!8] 2 Writing · 2 Thinking · 1 Retrying · 1 Read · 1 Waiting",
      "Yuna · Thinking [!8] 2 Writing · 2 Thinking · 1 Retrying · 1 Read · 1 other",
      "Yuna · Thinking [!8] 2 Writing · 2 Thinking · 1 Retrying · 2 other",
      "Yuna · Thinking [!8] 2 Writing · 2 Thinking · 3 other",
      "Yuna · Thinking [!8 more]",
    ]);
  });

  it("leaves off the agents the shown team does not name", () => {
    const unnamed = agent(null, "Thinking");
    expect(read(lineShapes([yuna, unnamed])[0])).toBe("Thinking");
    expect(read(lineShapes([agent(null, "Thinking", { lead: true }), eight[1]!])[0])).toBe(
      "Eren · Read",
    );
  });

  it("times each agent from the message that started its turn", () => {
    expect(
      turnStartedAt([
        { kind: "user_message", createdAtMs: 1 },
        { kind: "agent_message", createdAtMs: 2 },
        { kind: "peer_message", createdAtMs: 3 },
        { kind: "tool_activity", createdAtMs: 4 },
      ]),
    ).toBe(3);
    expect(turnStartedAt([{ kind: "agent_message", createdAtMs: 2 }])).toBeNull();
  });

  it("opens the list above the line, out of the flow, so the conversation never moves", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/WorkingAgents.module.css"),
      "utf8",
    );
    const above = /\.above \{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(above).toContain("position: absolute;");
    expect(above).toContain("inset-block-end: calc(100% + var(--space-8));");
    // The row never wraps, so it keeps one line's height at any count.
    const row =
      /\.row \{([^}]*)\}/u.exec(css.replace(/\.row \{\s*position: relative;\s*\}/u, ""))?.[1] ?? "";
    expect(row).toContain("white-space: nowrap;");
    expect(row).toContain("overflow: hidden;");
  });
});
